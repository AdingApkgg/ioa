import { createHmac } from "node:crypto";
import { hash } from "./review";

export const changeKey = (uid: string) => `ioa:change:${hash(uid)}`;

export function mailBinding(uid: string, session: string, id: string, from: string, to: string) {
  return hash(JSON.stringify([uid, session, id, from, to]));
}

export function mailProof(key: string, binding: string, oldCode: string, newCode: string) {
  return createHmac("sha256", key)
    .update(JSON.stringify(["ioa:change", binding, oldCode, newCode]))
    .digest("hex");
}
