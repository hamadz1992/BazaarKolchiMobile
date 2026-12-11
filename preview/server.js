import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
const root = process.cwd();
const types = {".html":"text/html; charset=utf-8",".css":"text/css; charset=utf-8",".js":"text/javascript; charset=utf-8",".json":"application/json; charset=utf-8",".svg":"image/svg+xml"};
const server = http.createServer(async (req,res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url,"http://localhost").pathname);
    const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    if (relative.includes("..")) { res.writeHead(400); res.end("Bad request"); return; }
    const data = await readFile(join(root,relative));
    res.writeHead(200,{"Content-Type":types[extname(relative)] || "application/octet-stream","Cache-Control":"no-cache"});
    res.end(data);
  } catch {
    res.writeHead(404,{"Content-Type":"text/plain; charset=utf-8"});
    res.end("Not found");
  }
});
const port = Number(process.env.PORT || 8080);
server.listen(port,"0.0.0.0",()=>console.log("Preview server listening on "+port));
