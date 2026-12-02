import { resolveJwtSecret } from "../../apps/api/src/lib/bootEnv.ts";
import fs from "node:fs";
const line = fs.readFileSync(".env.example","utf8").split(/\r?\n/).find(l=>l.startsWith("JWT_SECRET="))!;
const v = line.split("=")[1]!.replace(/"/g,"");
try { const s = resolveJwtSecret(v, "production"); console.log("PRODUCTION ACCEPTS .env.example JWT_SECRET (length", s.length, ")"); } catch(e){ console.log("rejected:", (e as Error).message); }
