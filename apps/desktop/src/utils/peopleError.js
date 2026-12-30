// Electron wraps sidecar exceptions in an IPC prefix and a Python traceback.
export function peopleError(error, t) {
  const message = error?.message || String(error);
  if (message.includes("unknown person group:")) {
    return { stale: true, message: t("nav:people.groupsChanged") };
  }
  if (message.includes("database is locked")) {
    return { message: t("nav:people.catalogBusy") };
  }
  return { message: message.includes("Traceback (most recent call last):")
    ? message.trim().split("\n").pop() : message };
}
