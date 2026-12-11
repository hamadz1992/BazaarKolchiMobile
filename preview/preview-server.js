const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const file=path.join(__dirname,'index.html');
http.createServer((req,res)=>{fs.readFile(file,(err,data)=>{if(err){res.writeHead(500);return res.end('Preview unavailable');}res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(data);});}).listen(process.env.PORT||8080,'0.0.0.0');
