// Agency search, backed by feeds.json (a slim export of the Mobility Database
// feeds catalog: active GTFS feeds only, with provider/name/location/url).
// Filters client-side as you type and fills #url on click — no backend.

(function () {
  const searchEl = document.getElementById("agencySearch");
  const resultsEl = document.getElementById("agencyResults");
  const urlEl = document.getElementById("url");
  if (!searchEl || !resultsEl || !urlEl) return;

  let feeds = [];
  let loaded = false;

  fetch("/assets/json/feeds.json")
    .then((res) => res.json())
    .then((data) => {
      feeds = data;
      loaded = true;
      searchEl.placeholder = `Search ${feeds.length} agencies…`;
    })
    .catch(() => {
      searchEl.placeholder = "Could not load feeds.json";
      searchEl.disabled = true;
    });

  function matches(feed, q) {
    return (
      feed.p.toLowerCase().includes(q) ||
      feed.n.toLowerCase().includes(q) ||
      feed.m.toLowerCase().includes(q) ||
      feed.s.toLowerCase().includes(q) ||
      feed.c.toLowerCase().includes(q)
    );
  }

  function render(list) {
    resultsEl.innerHTML = "";
    if (list.length === 0) {
      resultsEl.classList.add("hidden");
      return;
    }
    list.slice(0, 8).forEach((feed) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className =
        "w-full text-left px-4 py-2.5 hover:bg-ink/5 transition-colors border-b border-ink/10 last:border-b-0";
      const location = [feed.m, feed.s, feed.c].filter(Boolean).join(", ");
      row.innerHTML = `
        <span class="block text-sm">${escapeHtml(feed.p || feed.n)}</span>
        <span class="block text-xs text-muted">${escapeHtml(feed.n)}${location ? " · " + escapeHtml(location) : ""}</span>`;
      row.addEventListener("click", () => {
        urlEl.value = feed.u;
        urlEl.dispatchEvent(new Event("input", { bubbles: true }));
        resultsEl.classList.add("hidden");
        searchEl.value = feed.p || feed.n;
      });
      resultsEl.appendChild(row);
    });
    resultsEl.classList.remove("hidden");
  }

  function escapeHtml(s) {
    return String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  }

  searchEl.addEventListener("input", () => {
    const q = searchEl.value.trim().toLowerCase();
    if (!loaded || q.length < 2) {
      resultsEl.classList.add("hidden");
      return;
    }
    render(feeds.filter((f) => matches(f, q)));
  });

  document.addEventListener("click", (e) => {
    if (!resultsEl.contains(e.target) && e.target !== searchEl) {
      resultsEl.classList.add("hidden");
    }
  });
})();
