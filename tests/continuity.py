"""本地伪造时钟序列和服务响应，不读真实密钥、不投递。"""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"))
import social_config
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops"/"continuity"))
import monitor
import rotate

class Continuity(unittest.TestCase):
    def test_login_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            env, patch = (Path(tmp) / name for name in ("production.env","social.env"))
            original = "IOA_REGISTRATION=invite\nIOA_MAIL_MODE=http\n"
            env.write_text(original)
            env.chmod(0o600)
            values = "IOA_DISCORD_CLIENT_ID=123456\nIOA_DISCORD_CLIENT_SECRET=fixture\n"
            patch.write_text(values + "IOA_GOOGLE_CLIENT_ID=\nIOA_GOOGLE_CLIENT_SECRET=\n")
            patch.chmod(0o600)
            for _ in range(2):
                self.assertEqual(social_config.merge(env,patch),["discord"])
                self.assertEqual(env.read_text(),original + values)
                self.assertEqual(env.stat().st_mode & 0o777,0o600)
            for bad in (values + "IOA_REGISTRATION=public", values + values, values.replace("fixture","changed"),
                        "IOA_TELEGRAM_CLIENT_ID=123456", values.replace("fixture","$HOME")):
                patch.write_text(bad)
                with self.assertRaises(ValueError):
                    social_config.merge(env,patch)
                self.assertEqual(env.read_text(),original + values)
            patch.write_text(values)
            patch.chmod(0o644)
            with self.assertRaises(ValueError):
                social_config.merge(env,patch)
            other = Path(tmp) / "alias"
            other.symlink_to(env)
            with self.assertRaises(ValueError):
                social_config.merge(env,other)

    def test_dedup(self):
        sent=[]
        monitor.exercise("a"*16,lambda issues,run:sent.append((bool(issues),run)))
        self.assertEqual(sent,[(True,"a"*16),(False,"a"*16)])
        with self.assertRaises(ValueError):
            monitor.exercise("",self.fail)

    def test_counters(self):
        s=monitor.counters('ioa_pool_waiting 4\nioa_request_ms_count{action="other",status="200"} 50\nioa_request_ms_count{action="other",status="503"} 8\nioa_request_ms_count{action="login",status="429"} 30')
        self.assertEqual(s,dict(requests=88,failed=8,limited=30,waiting=4))
        self.assertEqual(len(monitor.assess(dict(requests=1,failed=0,limited=0),s)),3)
        self.assertEqual(monitor.assess(s,dict(requests=1,failed=0,limited=0,waiting=0)),[])
        with self.assertRaises(ValueError):
            monitor.counters("")

    def test_retention(self):
        names=[f"ioa-202612{d:02}T020000Z-abcdefgh" for d in range(1,25)]
        keep=rotate.retained(names)
        self.assertTrue(set(names[-7:]) <= keep)
        self.assertLess(len(keep), len(names))
        self.assertIn(names[-1],keep)

if __name__=="__main__":
    unittest.main()
