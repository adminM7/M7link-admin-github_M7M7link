M7 SERVER TEST BUILD

What changed:
- Added a real Node.js server-backed share API in m7-local-server.js.
- Created links are stored as JSON files in ./m7-shares/ on the server machine.
- Public links load data from the server when opened on another device.
- Owner key is required to create links; public visitors only need the share URL.
- Existing embedded links remain as a fallback if the local API is unavailable.

Run on a computer with Node.js 18+:
  Windows: double-click start-server.bat
  Linux/macOS: chmod +x start-server.sh && ./start-server.sh
Then open http://127.0.0.1:8787

The server prints M7 OWNER KEY in its console. Keep it private; paste it when M7 asks while creating a link.

Test on another device on the SAME Wi-Fi (optional):
1. Start server with M7_HOST=0.0.0.0 is not enabled in this safe build.
2. This build binds to 127.0.0.1 only, so it is private to the computer.
3. For worldwide public access, deploy this Node server to an always-online host or configure a public IP/router/firewall. This ZIP alone does not create a public IP or hosting.

Storage: data is saved in m7-shares/ beside the server. Back up that folder.
Security: use HTTPS before exposing it to the public internet. Do not share the owner key.

No external database, cloud storage, paste service, or phone-hosted server is added.

Mobile note (v23): The interface now includes responsive Android/mobile layout rules.
You may extract the ZIP on Android and try opening index.html in a browser for a local preview.
Some browser features can be restricted under file://. This does not run the Node server on the phone.
