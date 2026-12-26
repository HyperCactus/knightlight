(() => {
  const panel = document.getElementById("update-settings");
  if (!panel) return;
  const automatic = document.getElementById("desktop-update-auto");
  const check = document.getElementById("desktop-update-check");
  const status = document.getElementById("desktop-update-status");
  const version = document.getElementById("desktop-update-version");
  const note = document.getElementById("desktop-update-note");
  const request = (action) => location.assign("/.knightlight/updates/" + action);

  window.showDesktopUpdateStatus = (update) => {
    version.textContent = "Version " + update.version;
    automatic.checked = update.automatic;
    check.disabled = update.busy;
    status.textContent = update.message;
    note.textContent = update.canInstall
      ? "Download updates in the background and install them when you quit Knightlight."
      : "Check for releases in the background. Install new packages with your package manager.";
    panel.hidden = document.getElementById("update-settings-link").hidden = false;
  };
  automatic.onchange = () => request(automatic.checked ? "enable" : "disable");
  check.onclick = () => request("check");
})();
