import WebSocket from "ws";
const [udid, mode] = process.argv.slice(2);
const t0 = Date.now();
const ws = new WebSocket(`ws://127.0.0.1:18421/simulators/${udid}/stream?format=mjpeg`, { perMessageDeflate: false });
let n = 0;
ws.on("open", () => { console.log("open", Date.now()-t0); if (mode === "cfg") { ws.send(JSON.stringify({type:"set_fps",fps:10})); ws.send(JSON.stringify({type:"set_scale",scale:2})); } });
ws.on("message", (d, bin) => { console.log(bin ? "bin" : "txt", Date.now()-t0, bin ? d.length : d.toString().slice(0,200)); if (++n >= 3) { ws.close(); } });
setTimeout(() => { console.log("timeout"); process.exit(0); }, 12000);
ws.on("close", () => process.exit(0));
