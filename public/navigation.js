
(function () {
  const links = [
    ["HOME", "/home.html"],
    ["MARKETS", "/markets.html"],
    ["SCANNER", "/scanner.html"],
    ["PARLAYS", "/parlays.html"],
    ["QUICK ADD", "/quick-add.html"],
    ["GENERATOR", "/paper.html"]
  ];

  const style = document.createElement("style");
  style.textContent = `
    #global-nav {
      position:sticky;top:0;z-index:9999;
      display:flex;gap:7px;overflow-x:auto;
      padding:12px;background:#f9e9e7;
      border-bottom:2px solid #d9ad70;
      scrollbar-width:thin;
    }
    #global-nav a {
      flex:0 0 auto;text-decoration:none;
      color:#573c38;background:#fff8f1;
      border:1px solid #e5c9b8;border-radius:10px;
      padding:10px 13px;font-size:12px;font-weight:800;
    }
    #global-nav a.active {
      background:#e9c0c4;border-color:#bd8991;
    }
  `;
  document.head.appendChild(style);

  function addNav() {
    if (document.getElementById("global-nav")) return;
    const nav = document.createElement("nav");
    nav.id = "global-nav";
    const current = location.pathname;
    links.forEach(([label, href]) => {
      const a = document.createElement("a");
      a.href = href;
      a.textContent = label;
      if (current === href) a.classList.add("active");
      nav.appendChild(a);
    });
    document.body.insertBefore(nav, document.body.firstChild);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addNav);
  } else {
    addNav();
  }
})();

document.body.insertAdjacentHTML("beforeend", '<a href="/generator.html">GENERATOR</a>');
