import { crateMark } from "/assets/ui.js";
import { renderConsole } from "/assets/console.js";

const status = await fetch("/api/v1/setup/status").then((r) => r.json());
if (!status.setupRequired) {
  location.replace("/admin/server");
  await new Promise(() => {});
}

document.getElementById("kofra-mark").innerHTML = crateMark;
const params = new URLSearchParams(location.search);
let token = params.get("token") ?? sessionStorage.getItem("kofra-setup-token") ?? "";
if (params.get("token")) { sessionStorage.setItem("kofra-setup-token", token); history.replaceState(null, "", "/setup/server"); }
document.getElementById("continue").href = token ? `/setup?token=${encodeURIComponent(token)}` : "/setup";

if (!token) {
  token = prompt("Setup token (printed in the server log the first time Kofra starts)") ?? "";
  if (token) { sessionStorage.setItem("kofra-setup-token", token); document.getElementById("continue").href = `/setup?token=${encodeURIComponent(token)}`; }
}
await renderConsole(document.getElementById("console-root"), { token });
