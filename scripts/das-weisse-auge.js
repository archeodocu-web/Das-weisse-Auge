const MODULE_ID = "das-weisse-auge";
const WIKI_API = "https://de.wiki-aventurica.de/de/api.php";
const WIKI_BASE = "https://de.wiki-aventurica.de/wiki/";
const MAX_RESULTS = 80;
const MAX_WORLD_RESULTS_PER_COLLECTION = 8;
const MAX_PACK_RESULTS_PER_COLLECTION = 10;

const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
})[c]);

function stripHTML(value) {
  return String(value ?? "")
    .replace(/<section\b[^>]*class=["'][^"']*\bsecret\b[^"']*["'][^>]*>[\s\S]*?<\/section>/gi, " ")
    .replace(/<div\b[^>]*class=["'][^"']*\bsecret\b[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, " ")
    .replace(/<span\b[^>]*class=["'][^"']*\bsecret\b[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function canRead(doc) {
  if (!doc) return false;
  if (game.user?.isGM) return true;
  try {
    return doc.testUserPermission?.(game.user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER) ?? false;
  } catch {
    return false;
  }
}

// Read only a few commonly searchable text fields for a short result preview.
// This deliberately avoids serializing or traversing complete documents.
function extractPreview(doc) {
  const candidates = [
    doc?.system?.description?.value,
    doc?.system?.description,
    doc?.system?.details?.biography?.value,
    doc?.system?.details?.biography,
    doc?.text?.content,
    doc?.content,
    doc?.description,
    doc?.summary,
    doc?.system?.notes
  ];
  const snippets = [...new Set(candidates
    .filter(value => typeof value === "string")
    .map(stripHTML)
    .filter(value => value.length > 12))];
  return snippets.join(" ").slice(0, 260);
}

function resultArray(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.contents)) return value.contents;
  return [];
}

function scoreName(name, query) {
  const normalizedName = String(name ?? "").toLocaleLowerCase("de");
  const normalizedQuery = String(query ?? "").toLocaleLowerCase("de").trim();
  if (normalizedName === normalizedQuery) return 1000;
  if (normalizedName.startsWith(normalizedQuery)) return 400;
  if (normalizedName.includes(normalizedQuery)) return 200;
  return 0;
}

/**
 * Uses Foundry VTT's own searchable indexes instead of building a second,
 * memory-heavy index by loading every document in every compendium.
 *
 * World collections use DocumentCollection.search(). Compendia use
 * CompendiumCollection.getIndex() + search(). The complete document is only
 * requested through fromUuid() when the user opens a result.
 */
class WhiteEyeSearchIndex {
  constructor(onProgress) {
    this.onProgress = onProgress;
    this.lastErrors = [];
  }

  progress(message) {
    this.onProgress?.(message);
  }

  normalizeHit(hit, source, pack, query, order) {
    const name = hit?.name || hit?._source?.name || "Unbenannt";
    const identifier = hit?._id || hit?.id;
    let uuid = hit?.uuid || null;
    if (!uuid && pack && identifier) {
      try { uuid = pack.getUuid(identifier); } catch { /* Keep result visible without an open action. */ }
    }

    return {
      name,
      type: hit?.documentName || hit?.type || pack?.documentName || "Dokument",
      source,
      pack: pack?.metadata?.label || pack?.title || pack?.collection || "",
      uuid,
      body: extractPreview(hit),
      score: scoreName(name, query),
      order
    };
  }

  async search(query) {
    const cleanQuery = String(query ?? "").trim();
    if (!cleanQuery) return [];

    const hits = [];
    this.lastErrors = [];
    let order = 0;

    const worldCollections = [
      ["actors", "Welt · Akteure"],
      ["items", "Welt · Gegenstände"],
      ["journal", "Welt · Journale"],
      ["tables", "Welt · Würfeltabellen"],
      ["scenes", "Welt · Szenen"],
      ["macros", "Welt · Makros"]
    ];

    this.progress("Durchsuche Foundry-Weltdokumente …");
    for (const [key, label] of worldCollections) {
      if (hits.length >= MAX_RESULTS) break;
      const collection = game[key];
      if (!collection || typeof collection.search !== "function") continue;

      try {
        const found = resultArray(await collection.search({ query: cleanQuery }));
        let addedFromCollection = 0;
        for (const doc of found) {
          if (typeof doc?.testUserPermission === "function" && !canRead(doc)) continue;
          hits.push(this.normalizeHit(doc, label, null, cleanQuery, order++));
          addedFromCollection++;
          if (addedFromCollection >= MAX_WORLD_RESULTS_PER_COLLECTION || hits.length >= MAX_RESULTS) break;
        }
      } catch (error) {
        this.lastErrors.push(`${label}: ${error.message}`);
        console.warn(`${MODULE_ID} | Suche in ${label} fehlgeschlagen`, error);
      }
    }

    const packs = Array.from(game.packs ?? []).filter(pack => pack.visible && typeof pack.search === "function");
    this.progress(`Durchsuche Foundry-Kompendien … 0/${packs.length}`);

    let processedPacks = 0;
    for (const pack of packs) {
      if (hits.length >= MAX_RESULTS) break;
      try {
        // getIndex loads/caches only Foundry's lightweight index, not all Documents.
        if (typeof pack.getIndex === "function") await pack.getIndex();
        const found = resultArray(await pack.search({ query: cleanQuery }));
        for (const entry of found.slice(0, MAX_PACK_RESULTS_PER_COLLECTION)) {
          hits.push(this.normalizeHit(entry, "Kompendium", pack, cleanQuery, order++));
          if (hits.length >= MAX_RESULTS) break;
        }
      } catch (error) {
        this.lastErrors.push(`${pack.collection}: ${error.message}`);
        console.warn(`${MODULE_ID} | Suche im Kompendium ${pack.collection} fehlgeschlagen`, error);
      }
      processedPacks++;
      if (processedPacks % 5 === 0 || processedPacks === packs.length) {
        this.progress(`Durchsuche Foundry-Kompendien … ${processedPacks}/${packs.length}`);
        // Let Foundry update the interface between groups of lightweight index searches.
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }

    return hits
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, MAX_RESULTS)
      .map(({ order: _order, score: _score, ...hit }) => hit);
  }
}

async function searchWiki(query) {
  const url = new URL(WIKI_API);
  url.search = new URLSearchParams({
    action: "query",
    list: "search",
    srsearch: query,
    srlimit: "20",
    format: "json",
    origin: "*"
  }).toString();

  const response = await fetch(url.toString(), {
    headers: { "Accept": "application/json" }
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  return (data.query?.search ?? []).map(item => ({
    name: item.title,
    source: "Wiki Aventurica",
    snippet: stripHTML(item.snippet || ""),
    url: WIKI_BASE + encodeURIComponent(item.title.replace(/ /g, "_"))
  }));
}

class WhiteEyeApplication extends foundry.applications.api.HandlebarsApplicationMixin(foundry.applications.api.ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "das-weisse-auge-search",
    classes: ["das-weisse-auge"],
    tag: "section",
    window: { title: "Das Weiße Auge", icon: "fa-solid fa-eye", resizable: true },
    position: { width: 650, height: 560 },
    actions: {}
  };

  static PARTS = {
    main: { template: "modules/das-weisse-auge/templates/search.hbs" }
  };

  async _prepareContext() {
    return {
      query: "",
      status: "Gib einen Suchbegriff ein.",
      results: [],
      includeWiki: true
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    const input = root.querySelector(".dwa-query");
    const form = root.querySelector(".dwa-form");
    const status = root.querySelector(".dwa-status");
    const foundryOutput = root.querySelector(".dwa-output-foundry");
    const externalOutput = root.querySelector(".dwa-output-external");
    const submitButton = form?.querySelector('button[type="submit"]');
    const wikiToggle = root.querySelector(".dwa-wiki-toggle");
    const tabButtons = [...root.querySelectorAll(".dwa-tab")];
    const tabPanels = [...root.querySelectorAll(".dwa-tab-panel")];
    let requestId = 0;

    input?.focus();
    if (status) status.textContent = "Gib einen Suchbegriff ein.";
    if (wikiToggle) wikiToggle.checked = game.settings.get(MODULE_ID, "includeWiki");

    const setStatus = message => {
      if (status) status.textContent = message;
    };

    const activateTab = tabName => {
      for (const button of tabButtons) {
        const active = button.dataset.dwaTab === tabName;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-selected", String(active));
        button.tabIndex = active ? 0 : -1;
      }
      for (const panel of tabPanels) {
        const active = panel.dataset.dwaPanel === tabName;
        panel.classList.toggle("is-active", active);
        panel.hidden = !active;
      }
    };

    for (const button of tabButtons) {
      button.addEventListener("click", () => activateTab(button.dataset.dwaTab));
      button.addEventListener("keydown", event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const current = tabButtons.indexOf(button);
        const next = event.key === "ArrowRight"
          ? (current + 1) % tabButtons.length
          : (current - 1 + tabButtons.length) % tabButtons.length;
        tabButtons[next].focus();
        activateTab(tabButtons[next].dataset.dwaTab);
      });
    }

    const updateTabCount = (tabName, value) => {
      const button = root.querySelector(`.dwa-tab[data-dwa-tab="${tabName}"] .dwa-tab-count`);
      if (button) button.textContent = value;
    };

    const drawFoundry = hits => {
      if (!hits.length) return '<p class="dwa-empty">Keine Foundry-Treffer gefunden.</p>';
      return hits.map(hit => `
        <article class="dwa-result">
          ${hit.uuid
            ? `<button type="button" class="dwa-open-local" data-uuid="${escapeHTML(hit.uuid)}">${escapeHTML(hit.name)}</button>`
            : `<strong>${escapeHTML(hit.name)}</strong>`}
          <small>${escapeHTML(hit.type)} · ${escapeHTML(hit.source)}${hit.pack ? " · " + escapeHTML(hit.pack) : ""}</small>
          ${hit.body ? `<p>${escapeHTML(hit.body)}</p>` : ""}
        </article>`).join("");
    };

    const drawExternal = hits => {
      if (!hits.length) return '<p class="dwa-empty">Keine externen Treffer gefunden.</p>';
      return hits.map(hit => `
        <article class="dwa-result">
          <a href="${escapeHTML(hit.url)}" target="_blank" rel="noopener">${escapeHTML(hit.name)} ↗</a>
          <small>${escapeHTML(hit.source)}</small>
          <p>${escapeHTML(hit.snippet)}</p>
        </article>`).join("");
    };

    const attachFoundryOpenHandlers = () => {
      foundryOutput?.querySelectorAll(".dwa-open-local").forEach(button => {
        button.addEventListener("click", async event => {
          event.preventDefault();
          button.disabled = true;
          try {
            const uuid = button.dataset.uuid;
            if (!uuid) throw new Error("Für diesen Treffer ist keine Foundry-UUID hinterlegt.");
            const doc = await fromUuid(uuid);
            if (doc?.sheet) {
              await doc.sheet.render(true);
            } else {
              ui.notifications.warn("Der Foundry-Eintrag konnte nicht geöffnet werden.");
            }
          } catch (error) {
            console.error(`${MODULE_ID} | Öffnen fehlgeschlagen`, error);
            ui.notifications?.warn(`Der Foundry-Eintrag konnte nicht geöffnet werden: ${error.message}`);
          } finally {
            button.disabled = false;
          }
        });
      });
    };

    const runSearch = async () => {
      const query = input?.value.trim();
      const includeWiki = wikiToggle?.checked ?? true;
      if (!query) {
        foundryOutput.innerHTML = '<p class="dwa-empty">Gib einen Suchbegriff ein.</p>';
        externalOutput.innerHTML = includeWiki
          ? '<p class="dwa-empty">Gib einen Suchbegriff ein.</p>'
          : '<p class="dwa-empty">Wiki-Suche deaktiviert. Aktiviere „Wiki Aventurica mitsuchen“, um externe Verweise einzubeziehen.</p>';
        updateTabCount("foundry", "");
        updateTabCount("external", "");
        setStatus("Gib einen Suchbegriff ein.");
        return;
      }

      const currentRequest = ++requestId;
      foundryOutput.innerHTML = '<p class="dwa-empty">Foundry-Suche läuft …</p>';
      externalOutput.innerHTML = includeWiki
        ? '<p class="dwa-empty">Wiki Aventurica wird durchsucht …</p>'
        : '<p class="dwa-empty">Wiki-Suche deaktiviert.</p>';
      updateTabCount("foundry", "…");
      updateTabCount("external", includeWiki ? "…" : "");
      setStatus(includeWiki
        ? "Suche in Foundry und Wiki Aventurica läuft …"
        : "Suche in Foundry läuft …");
      if (submitButton) submitButton.disabled = true;

      try {
        // Run only the sources selected by the user. The Wiki option is
        // remembered locally for this Foundry client and defaults to enabled.
        const searches = [index.search(query)];
        if (includeWiki) searches.push(searchWiki(query));
        const results = await Promise.allSettled(searches);
        const foundryResult = results[0];
        const externalResult = includeWiki ? results[1] : null;
        if (currentRequest !== requestId) return;

        if (foundryResult.status === "fulfilled") {
          foundryOutput.innerHTML = drawFoundry(foundryResult.value);
          updateTabCount("foundry", `(${foundryResult.value.length})`);
          if (index.lastErrors.length) {
            foundryOutput.insertAdjacentHTML("beforeend", `
              <p class="dwa-warning">Einige Foundry-Bereiche konnten nicht durchsucht werden (${index.lastErrors.length}). Details stehen in der Browser-Konsole.</p>`);
          }
        } else {
          foundryOutput.innerHTML = `<p class="dwa-error">Foundry-Suche fehlgeschlagen: ${escapeHTML(foundryResult.reason?.message)}</p>`;
          updateTabCount("foundry", "(!)");
        }

        if (!includeWiki) {
          externalOutput.innerHTML = '<p class="dwa-empty">Wiki-Suche deaktiviert. Aktiviere „Wiki Aventurica mitsuchen“, um externe Verweise einzubeziehen.</p>';
          updateTabCount("external", "");
        } else if (externalResult.status === "fulfilled") {
          externalOutput.innerHTML = drawExternal(externalResult.value);
          updateTabCount("external", `(${externalResult.value.length})`);
        } else {
          const wikiSearchUrl = `https://de.wiki-aventurica.de/wiki/Spezial:Suche?search=${encodeURIComponent(query)}`;
          externalOutput.innerHTML = `
            <div class="dwa-error">
              Die direkte Wiki-Suche war nicht erreichbar: ${escapeHTML(externalResult.reason?.message)}.
              <a href="${escapeHTML(wikiSearchUrl)}" target="_blank" rel="noopener">Wiki-Suche im Browser öffnen ↗</a>
            </div>`;
          updateTabCount("external", "(!)");
        }

        attachFoundryOpenHandlers();
        const foundryCount = foundryResult.status === "fulfilled" ? foundryResult.value.length : "Fehler";
        if (includeWiki) {
          const externalCount = externalResult.status === "fulfilled" ? externalResult.value.length : "Fehler";
          setStatus(`Suche abgeschlossen · Foundry: ${foundryCount} · Externe Verweise: ${externalCount}.`);
        } else {
          setStatus(`Suche abgeschlossen · Foundry: ${foundryCount} · Wiki-Suche deaktiviert.`);
        }
      } finally {
        if (currentRequest === requestId && submitButton) submitButton.disabled = false;
      }
    };

    form?.addEventListener("submit", event => {
      event.preventDefault();
      runSearch();
    });

    wikiToggle?.addEventListener("change", async () => {
      const enabled = wikiToggle.checked;
      try {
        await game.settings.set(MODULE_ID, "includeWiki", enabled);
        setStatus(enabled
          ? "Wiki Aventurica wird bei Suchanfragen mit durchsucht."
          : "Wiki-Suche deaktiviert. Es wird nur Foundry durchsucht.");
      } catch (error) {
        wikiToggle.checked = !enabled;
        console.error(`${MODULE_ID} | Wiki-Einstellung konnte nicht gespeichert werden`, error);
        ui.notifications?.error("Die Wiki-Suche-Einstellung konnte nicht gespeichert werden.");
      }
    });

    input?.addEventListener("keydown", event => {
      if (event.key === "Escape") this.close();
    });

    activateTab("foundry");
  }
}

let index;
let app;
let shortcutCaptureHandler = null;

const DEFAULT_SHORTCUT = {
  code: "KeyK",
  key: "K",
  ctrl: false,
  alt: true,
  shift: true,
  meta: false
};

function getShortcut() {
  try {
    return JSON.parse(game.settings.get(MODULE_ID, "openShortcut"));
  } catch {
    return DEFAULT_SHORTCUT;
  }
}

function formatShortcut(shortcut) {
  if (!shortcut) return "Nicht festgelegt";
  const parts = [];
  if (shortcut.ctrl) parts.push("Ctrl");
  if (shortcut.alt) parts.push("Alt");
  if (shortcut.shift) parts.push("Shift");
  if (shortcut.meta) parts.push("Meta");
  parts.push(shortcut.key || shortcut.code || "?");
  return parts.join(" + ");
}

function shortcutMatches(event) {
  const shortcut = getShortcut();
  return event.code === shortcut.code
    && event.ctrlKey === Boolean(shortcut.ctrl)
    && event.altKey === Boolean(shortcut.alt)
    && event.shiftKey === Boolean(shortcut.shift)
    && event.metaKey === Boolean(shortcut.meta);
}

async function openWhiteEye() {
  if (!index) {
    ui.notifications.warn("Das Weiße Auge wird noch initialisiert. Bitte einen Moment warten.");
    return;
  }
  if (!app) app = new WhiteEyeApplication();
  await app.render(true);
}

class WhiteEyeShortcutSettings extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "das-weisse-auge-shortcut-settings",
    classes: ["das-weisse-auge-settings"],
    window: {
      title: "Das Weiße Auge – Tastenkombination",
      icon: "fa-solid fa-keyboard",
      resizable: false
    },
    position: { width: 430, height: "auto" }
  };

  async _renderHTML() {
    const content = document.createElement("div");
    content.className = "dwa-shortcut-settings";
    content.innerHTML = `
      <p>Lege hier die Tastenkombination fest, mit der du Das Weiße Auge im Spiel öffnest.</p>
      <div class="dwa-current-shortcut">
        <strong>Aktuelle Kombination:</strong>
        <kbd class="dwa-shortcut-label">${escapeHTML(formatShortcut(getShortcut()))}</kbd>
      </div>
      <p class="dwa-capture-status">Klicke auf „Tastenkombination aufnehmen“ und drücke anschließend deine gewünschte Taste oder Tastenkombination.</p>
      <div class="dwa-shortcut-actions">
        <button type="button" class="dwa-capture-shortcut"><i class="fa-solid fa-keyboard"></i> Tastenkombination aufnehmen</button>
        <button type="button" class="dwa-reset-shortcut"><i class="fa-solid fa-rotate-left"></i> Standard wiederherstellen</button>
      </div>
      <p class="hint">Tipp: Verwende möglichst mindestens eine Zusatztaste (Strg, Alt oder Shift), damit keine normalen Eingaben im Spiel abgefangen werden.</p>
    `;
    return content;
  }

  _replaceHTML(result, content, options) {
    content.replaceChildren(result);
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    const captureButton = root.querySelector(".dwa-capture-shortcut");
    const resetButton = root.querySelector(".dwa-reset-shortcut");
    const status = root.querySelector(".dwa-capture-status");

    captureButton?.addEventListener("click", () => {
      if (shortcutCaptureHandler) {
        window.removeEventListener("keydown", shortcutCaptureHandler, true);
        shortcutCaptureHandler = null;
      }

      status.textContent = "Warte auf Tastendruck … (Esc bricht ab)";
      captureButton.disabled = true;

      shortcutCaptureHandler = async event => {
        if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }

        event.preventDefault();
        event.stopImmediatePropagation();

        if (event.key === "Escape") {
          window.removeEventListener("keydown", shortcutCaptureHandler, true);
          shortcutCaptureHandler = null;
          captureButton.disabled = false;
          status.textContent = "Aufnahme abgebrochen. Die bisherige Kombination bleibt erhalten.";
          return;
        }

        const chosen = {
          code: event.code,
          key: event.key === " " ? "Space" : event.key,
          ctrl: event.ctrlKey,
          alt: event.altKey,
          shift: event.shiftKey,
          meta: event.metaKey
        };

        if (!chosen.code || chosen.code === "Unidentified") {
          captureButton.disabled = false;
          status.textContent = "Diese Taste konnte nicht erkannt werden. Bitte erneut versuchen.";
          window.removeEventListener("keydown", shortcutCaptureHandler, true);
          shortcutCaptureHandler = null;
          return;
        }

        try {
          await game.settings.set(MODULE_ID, "openShortcut", JSON.stringify(chosen));
          root.querySelector(".dwa-shortcut-label").textContent = formatShortcut(chosen);
          status.textContent = `Gespeichert: ${formatShortcut(chosen)}`;
        } catch (error) {
          console.error(`${MODULE_ID} | Tastenkombination konnte nicht gespeichert werden`, error);
          status.textContent = "Speichern fehlgeschlagen. Bitte erneut versuchen.";
        } finally {
          window.removeEventListener("keydown", shortcutCaptureHandler, true);
          shortcutCaptureHandler = null;
          captureButton.disabled = false;
        }
      };

      window.addEventListener("keydown", shortcutCaptureHandler, true);
    });

    resetButton?.addEventListener("click", async () => {
      await game.settings.set(MODULE_ID, "openShortcut", JSON.stringify(DEFAULT_SHORTCUT));
      root.querySelector(".dwa-shortcut-label").textContent = formatShortcut(DEFAULT_SHORTCUT);
      status.textContent = `Standard wiederhergestellt: ${formatShortcut(DEFAULT_SHORTCUT)}`;
    });
  }

  async _onClose(options) {
    if (shortcutCaptureHandler) {
      window.removeEventListener("keydown", shortcutCaptureHandler, true);
      shortcutCaptureHandler = null;
    }
    return super._onClose(options);
  }
}

Hooks.once("init", () => {
  // Client-local preference. Enabled by default, but users can toggle it
  // directly in the search window.
  game.settings.register(MODULE_ID, "includeWiki", {
    name: "Wiki Aventurica mitsuchen",
    hint: "Legt fest, ob externe Wiki-Verweise parallel zur Foundry-Suche abgefragt werden.",
    scope: "client", config: false, type: Boolean, default: true
  });

  game.settings.register(MODULE_ID, "openShortcut", {
    name: "Öffnen-Tastenkombination",
    hint: "Wird über die Schaltfläche „Tastenkombination einstellen“ aufgenommen.",
    scope: "client", config: false, type: String,
    default: JSON.stringify(DEFAULT_SHORTCUT)
  });

  game.settings.registerMenu(MODULE_ID, "shortcutSettings", {
    name: "Tastenkombination für Das Weiße Auge",
    label: "Tastenkombination einstellen",
    hint: "Wähle die Tastenkombination, mit der sich das Suchfenster öffnet.",
    icon: "fa-solid fa-keyboard",
    type: WhiteEyeShortcutSettings,
    restricted: false
  });
});

Hooks.once("ready", () => {
  // No startup crawl: the native Foundry index is consulted only after a search.
  index = new WhiteEyeSearchIndex(message => {
    if (app?.rendered) {
      const status = app.element.querySelector(".dwa-status");
      if (status) status.textContent = message;
    }
  });

  window.addEventListener("keydown", event => {
    if (event.repeat || event.isComposing) return;
    const target = event.target;
    if (target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true']"))) return;
    if (!shortcutMatches(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openWhiteEye();
  }, true);

  console.info(`${MODULE_ID} | V14 bereit. Keine automatische Vollindexierung beim Start. Tastenkombination im Spiel unter Einstellungen > Modul-Einstellungen > Das Weiße Auge festlegen.`);
});
