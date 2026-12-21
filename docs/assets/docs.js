/*
 * Developer guide behaviour: search, copy buttons, the menu on small screens
 * and highlighting the current section in "On this page".
 */
(() => {
  const basePath = document.body.dataset.basePath || "";

  /* ---------- Search ---------- */

  const input = document.getElementById("search-input");
  const results = document.getElementById("search-results");
  const groups = document.getElementById("nav-groups");
  let index = null;
  let selected = 0;

  async function loadIndex() {
    if (!index) {
      const response = await fetch(`${basePath}/search-index.json`);
      index = await response.json();
    }
    return index;
  }

  function search(pages, query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = [];

    for (const page of pages) {
      for (const section of page.sections) {
        const heading = section.heading || page.title;
        const haystack = `${page.title} ${heading} ${section.text}`.toLowerCase();
        if (!words.every((word) => haystack.includes(word))) continue;

        let score = 0;
        for (const word of words) {
          if (page.title.toLowerCase().includes(word)) score += 5;
          if (heading.toLowerCase().includes(word)) score += 3;
          if (section.text.toLowerCase().includes(word)) score += 1;
        }
        matches.push({ page, section, heading, score });
      }
    }

    return matches.sort((a, b) => b.score - a.score).slice(0, 12);
  }

  function render(matches, query) {
    results.replaceChildren();

    if (matches.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = `Nothing matches “${query}”. Try a shorter or different word.`;
      results.append(empty);
      return;
    }

    const list = document.createElement("ul");
    matches.forEach((match, position) => {
      const link = document.createElement("a");
      link.href = `${basePath}/${match.page.slug}${match.section.id ? `#${match.section.id}` : ""}`;
      if (position === selected) link.classList.add("is-selected");

      const title = document.createElement("span");
      title.className = "result-title";
      title.textContent = match.section.id ? match.heading : match.page.title;

      const where = document.createElement("span");
      where.className = "result-section";
      where.textContent = match.section.id ? match.page.title : match.page.summary;

      link.append(title, where);
      const item = document.createElement("li");
      item.append(link);
      list.append(item);
    });
    results.append(list);
  }

  async function update() {
    const query = input.value.trim();
    if (!query) {
      results.hidden = true;
      groups.hidden = false;
      return;
    }
    selected = 0;
    const matches = search(await loadIndex(), query);
    render(matches, query);
    results.hidden = false;
    groups.hidden = true;
  }

  if (input) {
    input.addEventListener("input", update);
    input.addEventListener("keydown", (event) => {
      const links = [...results.querySelectorAll("a")];
      if (event.key === "Escape") {
        input.value = "";
        update();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (links.length === 0) return;
        event.preventDefault();
        selected = (selected + (event.key === "ArrowDown" ? 1 : -1) + links.length) % links.length;
        links.forEach((link, position) => link.classList.toggle("is-selected", position === selected));
      } else if (event.key === "Enter" && links[selected]) {
        window.location.href = links[selected].href;
      }
    });

    document.addEventListener("keydown", (event) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
      if (event.key === "/" && !typing) {
        event.preventDefault();
        document.body.classList.add("nav-open");
        input.focus();
      }
    });
  }

  /* ---------- Copy buttons on code blocks ---------- */

  for (const figure of document.querySelectorAll("figure.code")) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-button";
    button.textContent = "Copy";
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(figure.querySelector("code").innerText);
        button.textContent = "Copied";
      } catch {
        button.textContent = "Select and copy";
      }
      button.classList.add("is-done");
      setTimeout(() => {
        button.textContent = "Copy";
        button.classList.remove("is-done");
      }, 1500);
    });
    figure.append(button);
  }

  /* ---------- Menu on small screens ---------- */

  const menuButton = document.querySelector(".menu-button");
  menuButton?.addEventListener("click", () => {
    const open = document.body.classList.toggle("nav-open");
    menuButton.setAttribute("aria-expanded", String(open));
  });

  /* ---------- Current section in "On this page" ---------- */

  const tocLinks = new Map(
    [...document.querySelectorAll(".toc a")].map((link) => [link.getAttribute("href").slice(1), link]),
  );
  if (tocLinks.size > 0 && "IntersectionObserver" in window) {
    const visible = new Set();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        }
        const current = [...tocLinks.keys()].find((id) => visible.has(id));
        if (!current) return;
        tocLinks.forEach((link, id) => link.classList.toggle("is-current", id === current));
      },
      { rootMargin: "-60px 0px -60% 0px" },
    );
    tocLinks.forEach((link, id) => {
      const heading = document.getElementById(id);
      if (heading) observer.observe(heading);
    });
  }
})();
