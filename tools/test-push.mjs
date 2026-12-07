// Round-trip: JS encrypt -> Python (cryptography) decrypt, JS VAPID JWT -> Python verify.
import { execFileSync } from "node:child_process";
import { setEnv } from "../src/lib/runtime.js";
import * as db from "../src/lib/db.js";
import { openD1 } from "./d1shim.mjs";
import * as push from "../src/push.js";
const py = `
import base64, json, sys
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import serialization, hashes
k = ec.generate_private_key(ec.SECP256R1())
pub = k.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
import os
auth = os.urandom(16)
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=").decode()
open("/tmp/ua_priv.pem","wb").write(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
print(json.dumps({"p256dh": b(pub), "auth": b(auth)}))`;
const ua = JSON.parse(execFileSync("python3", ["-c", py]).toString());
const enc = await push.encrypt(ua.p256dh, ua.auth, new TextEncoder().encode(JSON.stringify({ title: "হ্যালো", body: "test" })));
const dec = `
import base64, sys, json
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import serialization, hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
d = base64.b64decode(sys.argv[1]); ua = json.loads(sys.argv[2])
pad = lambda s: s + "=" * (-len(s) % 4)
k = serialization.load_pem_private_key(open("/tmp/ua_priv.pem","rb").read(), None)
ua_pub = base64.urlsafe_b64decode(pad(ua["p256dh"])); auth = base64.urlsafe_b64decode(pad(ua["auth"]))
salt = d[:16]; idlen = d[20]; as_pub = d[21:21+idlen]; ct = d[21+idlen:]
shared = k.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_pub))
ikm = HKDF(hashes.SHA256(), 32, auth, b"WebPush: info\\x00" + ua_pub + as_pub).derive(shared)
cek = HKDF(hashes.SHA256(), 16, salt, b"Content-Encoding: aes128gcm\\x00").derive(ikm)
nonce = HKDF(hashes.SHA256(), 12, salt, b"Content-Encoding: nonce\\x00").derive(ikm)
print(AESGCM(cek).decrypt(nonce, ct, None).rstrip(b"\\x02").decode())`;
const out = execFileSync("python3", ["-c", dec, Buffer.from(enc).toString("base64"), JSON.stringify(ua)]).toString().trim();
console.log("decrypted by Python:", out);
// VAPID
const d1 = openD1("/tmp/push-test.db", new URL("../schema.sql", import.meta.url).pathname); db.bind(d1); setEnv({ SECRET_KEY: "x" });
const pub = await push.public_key(); const jwt = await push._jwt("https://fcm.googleapis.com");
const ver = `
import base64, sys
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives import hashes
pad = lambda s: s + "=" * (-len(s) % 4)
pub = base64.urlsafe_b64decode(pad(sys.argv[1])); h, c, s = sys.argv[2].split(".")
sig = base64.urlsafe_b64decode(pad(s))
ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), pub).verify(encode_dss_signature(int.from_bytes(sig[:32],"big"), int.from_bytes(sig[32:],"big")), (h+"."+c).encode(), ec.ECDSA(hashes.SHA256()))
print("VAPID JWT verified by Python")`;
console.log(execFileSync("python3", ["-c", ver, pub, jwt]).toString().trim());
// keys survive a "restart": same public key from stored PKCS8
const again = await push.public_key(); console.log("stable key:", again === pub);
