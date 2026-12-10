const MODULE_ID = "das-weisse-auge";
const WIKI_API = "https://de.wiki-aventurica.de/de/api.php";
const WIKI_BASE = "https://de.wiki-aventurica.de/wiki/";
const MAX_RESULTS = 80;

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
    .replace(/\s+/g, " ")
    .trim();
}

function extractText(doc) {
  const parts = [];
  const seen = new WeakSet();
  const walk = (value, depth=0) => {
    if (depth > 10 || value == null) return;
    if (typeof value === "string") {
      const clean = stripHTML(value);
      if (clean.length > 1 && clean.length < 80000) parts.push(clean);
      return;
    }
    if (typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const child of value) walk(child, depth+1);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (["_id","id","uuid","img","thumb","ownership","folder","sort","flags","_stats","effects"].includes(key)) continue;
      walk(child, depth+1);
    }
  };
  try { walk(doc.toObject()); } catch { walk(doc); }
  return [...new Set(parts)].join(" ").slice(0,120000);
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

class WhiteEyeSearchIndex {
  constructor(onProgress) {
    this.onProgress = onProgress;
    this.docs = [];
    this.ready = false;
    this.buildPromise = null;
    this.packErrors = [];
    this.lastBuilt = null;
  }

  progress(message) {
    this.onProgress?.(message);
  }

  async build(force=false) {
    if (this.ready && !force) return this.docs;
    if (this.buildPromise && !force) return this.buildPromise;
    this.buildPromise = this._build();
    try { return await this.buildPromise; }
    finally { this.buildPromise = null; }
  }

  async _build() {
    this.docs = [];
    this.packErrors = [];
    const add = (doc, source, packName="") => {
      if (!canRead(doc)) return;
      const body = extractText(doc);
      const name = doc.name || "Unbenannt";
      this.docs.push({
        name,
        type: doc.documentName || doc.constructor?.metadata?.name || "Dokument",
        source,
        pack: packName,
        uuid: doc.uuid || null,
        body,
        haystack: `${name} ${body}`.toLocaleLowerCase("de")
      });
    };

    const worldCollections = [
      ["actors", "Akteure"], ["items", "Gegenstände"], ["journal", "Journale"],
      ["tables", "Würfeltabellen"], ["scenes", "Szenen"], ["macros", "Makros"]
    ];
    for (const [key,label] of worldCollections) {
      const collection = game[key];
      for (const doc of collection?.contents ?? []) add(doc, `Welt · ${label}`);
    }

    const packs = Array.from(game.packs ?? []).filter(pack => pack.visible);
    let completed = 0;
    this.progress(`Durchsuche ${packs.length} zugängliche Kompendien …`);

    for (const pack of packs) {
      completed++;
      this.progress(`Kompendien werden gelesen: ${completed}/${packs.length} · ${pack.metadata?.label || pack.collection}`);
      try {
        // V14 CompendiumCollection#getDocuments loads full documents, not just index metadata.
        const documents = await pack.getDocuments();
        for (const doc of documents) add(doc, "Kompendium", pack.metadata?.label || pack.collection);
      } catch (error) {
        this.packErrors.push(`${pack.collection}: ${error.message}`);
        console.warn(`${MODULE_ID} | Kompendium nicht lesbar: ${pack.collection}`, error);
      }
    }

    this.ready = true;
    this.lastBuilt = Date.now();
    this.progress(`Index bereit: ${this.docs.length} Einträge aus Welt und Kompendien.`);
    return this.docs;
  }

  async search(query) {
    await this.build();
    const terms = query.toLocaleLowerCase("de").trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const hits = [];
    for (const doc of this.docs) {
      if (!terms.every(term => doc.haystack.includes(term))) continue;
      const name = doc.name.toLocaleLowerCase("de");
      let score = name === terms.join(" ") ? 100 : 0;
      if (name.startsWith(terms.join(" "))) score += 35;
      if (name.includes(terms.join(" "))) score += 20;
      score += terms.reduce((n,t) => n + (doc.haystack.split(t).length-1), 0);
      hits.push({...doc, score});
    }
    return hits.sort((a,b)=>b.score-a.score).slice(0,MAX_RESULTS);
  }

  invalidate() {
    this.ready = false;
    this.docs = [];
    this.packErrors = [];
  }
}

async function searchWiki(query) {
  const url = new URL(WIKI_API);
  url.search = new URLSearchParams({
    action:"query", list:"search", srsearch:query, srlimit:"20",
    format:"json", origin:"*"
  }).toString();
  const response = await fetch(url.toString(), {headers:{"Accept":"application/json"}});
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  return (data.query?.search ?? []).map(item => ({
    name:item.title,
    source:"Wiki Aventurica",
    snippet:stripHTML(item.snippet || ""),
    url:WIKI_BASE + encodeURIComponent(item.title.replace(/ /g,"_"))
  }));
}

class WhiteEyeApplication extends foundry.applications.api.HandlebarsApplicationMixin(foundry.applications.api.ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "das-weisse-auge-search",
    classes: ["das-weisse-auge"],
    tag: "section",
    window: { title: "Das Weiße Auge", icon: "fa-solid fa-eye", resizable: true },
    position: { width: 610, height: 480 },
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
      includeWiki: game.settings.get(MODULE_ID, "includeWiki")
    };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    const input = root.querySelector(".dwa-query");
    const form = root.querySelector(".dwa-form");
    const output = root.querySelector(".dwa-output");
    const status = root.querySelector(".dwa-status");
    const wikiToggle = root.querySelector(".dwa-wiki-toggle");
    const refresh = root.querySelector(".dwa-refresh");
    input?.focus();

    const setStatus = message => { if (status) status.textContent = message; };
    const drawLocal = (hits) => {
      if (!hits.length) return `<p class="dwa-empty">Keine lokalen Treffer.</p>`;
      return hits.map(hit => `
        <article class="dwa-result">
          <button type="button" class="dwa-open-local" data-uuid="${escapeHTML(hit.uuid)}">${escapeHTML(hit.name)}</button>
          <small>${escapeHTML(hit.type)} · ${escapeHTML(hit.source)}${hit.pack ? " · "+escapeHTML(hit.pack) : ""}</small>
          <p>${escapeHTML(hit.body.slice(0,260) || "Kein Textauszug verfügbar.")}</p>
        </article>`).join("");
    };
    const drawWiki = hits => {
      if (!hits.length) return `<p class="dwa-empty">Keine Wiki-Treffer.</p>`;
      return hits.map(hit => `
        <article class="dwa-result">
          <a href="${escapeHTML(hit.url)}" target="_blank" rel="noopener">${escapeHTML(hit.name)} ↗</a>
          <small>Wiki Aventurica</small>
          <p>${escapeHTML(hit.snippet)}</p>
        </article>`).join("");
    };

    const runSearch = async () => {
      const query = input?.value.trim();
      if (!query) {
        output.innerHTML = "";
        setStatus("Gib einen Suchbegriff ein.");
        return;
      }
      output.innerHTML = "";
      setStatus("Suche wird vorbereitet …");
      const localTask = index.search(query);
      const wikiTask = wikiToggle?.checked ? searchWiki(query) : Promise.resolve(null);
      const [localResult, wikiResult] = await Promise.allSettled([localTask, wikiTask]);
      let markup = "";
      if (localResult.status === "fulfilled") {
        markup += `<h3>Foundry · ${localResult.value.length} Treffer</h3>${drawLocal(localResult.value)}`;
      } else {
        markup += `<p class="dwa-error">Foundry-Suche fehlgeschlagen: ${escapeHTML(localResult.reason?.message)}</p>`;
      }
      if (wikiResult.status === "fulfilled" && wikiResult.value) {
        markup += `<h3>Wiki Aventurica · ${wikiResult.value.length} Treffer</h3>${drawWiki(wikiResult.value)}`;
      } else if (wikiResult.status === "rejected") {
        const wikiSearchUrl = `https://de.wiki-aventurica.de/wiki/Spezial:Suche?search=${encodeURIComponent(query)}`;
        markup += `<div class="dwa-error">Die direkte Wiki-Suche war nicht erreichbar: ${escapeHTML(wikiResult.reason?.message)}. <a href="${escapeHTML(wikiSearchUrl)}" target="_blank" rel="noopener">Suche auf Wiki Aventurica öffnen ↗</a></div>`;
      }
      output.innerHTML = markup;
      setStatus(`Suche abgeschlossen. ${index.docs.length} lokale Einträge indexiert.`);
      output.querySelectorAll(".dwa-open-local").forEach(link => {
        link.addEventListener("click", async event => {
          event.preventDefault();
          try {
            const uuid = link.dataset.uuid;
            if (!uuid) throw new Error("Für diesen Treffer ist keine Foundry-UUID hinterlegt.");
            const doc = await fromUuid(uuid);
            if (doc?.sheet) {
              await doc.sheet.render(true);
            } else {
              ui.notifications.warn("Der Foundry-Eintrag konnte nicht geöffnet werden.");
            }
          } catch (error) {
            console.error(`${MODULE_ID} | Öffnen fehlgeschlagen`, error);
          }
        });
      });
    };

    form?.addEventListener("submit", event => { event.preventDefault(); runSearch(); });
    input?.addEventListener("keydown", event => {
      if (event.key === "Escape") this.close();
    });
    refresh?.addEventListener("click", async () => {
      index.invalidate();
      output.innerHTML = "";
      setStatus("Suchindex wird neu aufgebaut …");
      await index.build(true);
      setStatus(`Index aktualisiert: ${index.docs.length} Einträge.`);
    });
    input?.addEventListener("input", () => {
      // Search only on Enter/button: avoids repeatedly crawling a large pack collection.
    });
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
  // ApplicationV2 renders asynchronously. Await the render and do not call
  // bringToFront during frame construction (that caused an undefined style error).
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
  game.settings.register(MODULE_ID, "includeWiki", {
    name: "Wiki Aventurica mitsuchen",
    hint: "Die externe Wiki-Suche standardmäßig aktivieren.",
    scope: "client", config: true, type: Boolean, default: true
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
  index = new WhiteEyeSearchIndex(message => {
    if (app?.rendered) {
      const status = app.element.querySelector(".dwa-status");
      if (status) status.textContent = message;
    }
  });

  // The chosen shortcut is stored as a client setting, independently for each user.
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

  Hooks.on("createActor", () => index.invalidate());
  Hooks.on("updateActor", () => index.invalidate());
  Hooks.on("createItem", () => index.invalidate());
  Hooks.on("updateItem", () => index.invalidate());
  Hooks.on("createJournalEntry", () => index.invalidate());
  Hooks.on("updateJournalEntry", () => index.invalidate());
  Hooks.on("updateCompendium", () => index.invalidate());
  console.info(`${MODULE_ID} | V14 bereit. Tastenkombination im Spiel unter Einstellungen > Modul-Einstellungen > Das Weiße Auge festlegen.`);
});
