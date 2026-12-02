import Fastify from "fastify";

async function main() {
const app = Fastify({ trustProxy: true });
app.get("/ip", async (req) => ({ ip: req.ip }));

for (const xff of [undefined, "1.2.3.4", "9.9.9.9, 10.0.0.5"]) {
  const headers: Record<string, string> = {};
  if (xff) headers["x-forwarded-for"] = xff;
  const response = await app.inject({
    method: "GET",
    url: "/ip",
    remoteAddress: "10.0.0.5",
    headers
  });
  console.log(`XFF=${xff ?? "(none)"} ip=${response.json().ip}`);
}

await app.close();
}

void main();
