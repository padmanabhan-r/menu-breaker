// Lists the models this Nebius key can use, with no tokens spent. Never prints the key.
import OpenAI from "openai";

if (!process.env.NEBIUS_API_KEY) {
  console.log("NEBIUS_API_KEY is not set in .env");
  process.exit(1);
}
const client = new OpenAI({ baseURL: "https://api.tokenfactory.nebius.com/v1/", apiKey: process.env.NEBIUS_API_KEY });
const list = await client.models.list();
const ids = [];
for await (const m of list) ids.push(m.id);
console.log(ids.length, "models");
console.log(ids.sort().join("\n"));
