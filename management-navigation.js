/* Clean 2-tab Navigation for Management Portal */
(() => {
  const app = document.getElementById("managementApp");
  const pages = [...document.querySelectorAll(".page-view")];
  const tabs = [...document.querySelectorAll(".nav-tab[data-page]")];

  function showPage(pageId) {
    const selectedPage = pages.find((page) => page.id === pageId) || pages[0];
    if (!selectedPage) return;

    pages.forEach((page) => {
      page.classList.toggle("active-page", page.id === selectedPage.id);
    });

    tabs.forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.page === selectedPage.id);
    });

    window.dispatchEvent(new CustomEvent("wimb:management-page", {
      detail: { pageId: selectedPage.id }
    }));

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  window.showManagementPage = showPage;

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => showPage(tab.dataset.page));
  });

  document.querySelectorAll("[data-go]").forEach((button) => {
    button.addEventListener("click", () => showPage(button.dataset.go));
  });

  if (app) {
    const observer = new MutationObserver(() => {
      if (!app.classList.contains("hidden")) {
        showPage("homePage");
      }
    });

    observer.observe(app, { attributes: true, attributeFilter: ["class", "style"] });

    if (!app.classList.contains("hidden")) {
      showPage("homePage");
    }
  }
})();
