M7 LOCAL-ONLY - PATCHED BUILD

Run on Windows:
  double-click start-server.bat
  open http://127.0.0.1:8787

Run on Linux/macOS:
  chmod +x start-server.sh
  ./start-server.sh
  open http://127.0.0.1:8787

Important local-only limits:
- The server binds to 127.0.0.1 only. It is private to this device.
- No external Cloud/paste providers are used for project sharing.
- Share links embed compressed project data in the URL and therefore have a size limit.
- Email/OTP verification is not available without an email delivery/verification service. The UI now reports this honestly.
- Website Connector stores endpoint metadata locally only; it does not make a real connection or store API keys.
- Account registration is a local profile, not server-authenticated identity.
- Browser-side role controls are not a security boundary. Do not expose the local API to an untrusted network.

Smoke test performed in the build environment:
- JavaScript syntax: all .js files passed `node --check`.
- HTTP/API smoke test: 12/12 passed (homepage, health, CRUD, JS Vault, traversal rejection).
- Cross-origin API writes are rejected when an Origin header does not match the request host.

No external server, hosted database, or cloud storage is added.
