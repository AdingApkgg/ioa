#!/usr/bin/env python3
"""将已校验发布包的镜像 ID 映射到当前 Docker 存储驱动，输出供 Compose 使用的变量。"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def resolve(folder, pin):
    sums = (folder / "SHA256SUMS").read_bytes()
    require(hashlib.sha256(sums).hexdigest() == pin, "清单摘要错误")
    subprocess.run(["sha256sum", "--check", "--strict", "--status", "SHA256SUMS"],
                   cwd=folder, check=True, timeout=120)
    version = folder.name
    ids = dict(line.split("=", 1) for line in (folder / "images.env").read_text().splitlines())
    blobs = {}
    with tarfile.open(folder / "images.tar.gz", "r|gz") as archive:
        for item in archive:
            if not item.isfile() or item.size > 1024 * 1024:
                continue
            if item.name not in ("manifest.json", "index.json") and not item.name.startswith("blobs/sha256/"):
                continue
            require(item.name not in blobs, "镜像包内有重复文件")
            blobs[item.name] = archive.extractfile(item).read()

    def read(digest):
        data = blobs["blobs/" + digest.replace(":", "/")]
        require("sha256:" + hashlib.sha256(data).hexdigest() == digest, "OCI 对象摘要错误")
        return json.loads(data)

    roots = {entry["digest"] for entry in json.loads(blobs["index.json"])["manifests"]}
    manifest = json.loads(blobs["manifest.json"])
    result = []
    for service in ("api", "web"):
        key = f"IOA_{service.upper()}_IMAGE"
        tag = f"ioa-{service}:{version}"
        [image] = json.loads(subprocess.check_output(
            ["docker", "image", "inspect", tag], timeout=10))
        require((image["Os"], image["Architecture"]) == ("linux", "amd64"), "平台不符")
        original = ids[key]
        [record] = [x for x in manifest if x["RepoTags"] == [tag]]
        config_id = record["Config"].removeprefix("blobs/").replace("/", ":")
        if original != config_id:
            require(original in roots, "受信索引缺失")
            obj = read(original)
            if "manifests" in obj:
                [entry] = [m for m in obj["manifests"] if m.get("platform", {}).get("os") == "linux"
                           and m["platform"].get("architecture") == "amd64"]
                obj = read(entry["digest"])
            require(obj["config"]["digest"] == config_id, "镜像配置与索引不符")
            require(record["Layers"] == ["blobs/" + l["digest"].replace(":", "/")
                                         for l in obj["layers"]], "镜像层顺序不符")
        config = read(config_id)
        require(config["rootfs"]["diff_ids"] == image["RootFS"]["Layers"], "已加载镜像层不符")
        require(image["Id"] in (original, config_id), "本机 Docker ID 不匹配")
        result.append(f'{key}={image["Id"]}')
    return "\n".join(result)


if __name__ == "__main__":
    print(resolve(Path(sys.argv[1]).resolve(), sys.argv[2]))
