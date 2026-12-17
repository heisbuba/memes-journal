// Theme: follows the system until a choice is made, then remembers it
{
  const root = document.documentElement;
  const systemDark = matchMedia("(prefers-color-scheme: dark)");
  const BROWSER_BAR_COLORS = { light: "#f4f5f8", dark: "#0f1218" };
  const activeTheme = () => localStorage.getItem("theme") ?? (systemDark.matches ? "dark" : "light");

  const syncControls = () => {
    const theme = activeTheme();
    document.querySelector('meta[name="theme-color"]').content = BROWSER_BAR_COLORS[theme];
    const radio = document.querySelector(`input[name="theme"][value="${theme}"]`);
    if (radio) radio.checked = true;
  };

  const savedTheme = localStorage.getItem("theme");
  if (savedTheme) root.dataset.theme = savedTheme;
  syncControls();
  document.addEventListener("DOMContentLoaded", syncControls);
  systemDark.addEventListener("change", syncControls);
  document.addEventListener("change", ({ target }) => {
    if (target.name !== "theme") return;
    localStorage.setItem("theme", target.value);
    root.dataset.theme = target.value;
    syncControls();
  });
}
