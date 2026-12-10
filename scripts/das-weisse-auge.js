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
    this.wordIndex = new Map();
    this.vocabulary = [];
    this.ready = false;
    this.buildPromise = null;
    this.packErrors = [];
    this.lastBuilt = null;
    this.statusMessage = "Suchindex wurde noch nicht aufgebaut.";
    this.generation = 0;
  }

  progress(message) {
    this.statusMessage = message;
    this.onProgress?.(message);
  }

  async build(force=false) {
    // Searches wait for an active startup build instead of starting a second one.
    if (this.buildPromise) {
      if (!force) return this.buildPromise;
      try { await this.buildPromise; } catch { /* A manual refresh is allowed to retry. */ }
    }
    if (this.ready && !force) return this.docs;

    // If documents change while a build is running, repeat the build once the
    // current pass finishes so no partially stale index is marked as ready.
    const task = (async () => {
      let result;
      let builtGeneration;
      do {
        builtGeneration = this.generation;
        result = await this._build(builtGeneration);
      } while (builtGeneration !== this.generation);
      return result;
    })();
    this.buildPromise = task;
    try {
      return await task;
    } finally {
      if (this.buildPromise === task) this.buildPromise = null;
    }
  }

  async _build(generation) {
    this.docs = [];
    this.wordIndex = new Map();
    this.vocabulary = [];
    this.packErrors = [];
    this.ready = false;

    const add = (doc, source, packName="") => {
      if (!canRead(doc)) return;
      const body = extractText(doc);
      const name = doc.name || "Unbenannt";
      const haystack = `${name} ${body}`.toLocaleLowerCase("de");
      const entry = {
        name,
        type: doc.documentName || doc.constructor?.metadata?.name || "Dokument",
        source,
        pack: packName,
        uuid: doc.uuid || null,
        body,
        haystack
      };
      const docId = this.docs.length;
      this.docs.push(entry);

      // Store each word once per document. Query-time lookup can then skip
      // almost all documents while still supporting partial-word searches.
      const words = new Set(haystack.match(/[\p{L}\p{N}]+/gu) ?? []);
      for (const word of words) {
        let postings = this.wordIndex.get(word);
        if (!postings) this.wordIndex.set(word, postings = []);
        postings.push(docId);
      }
    };

    const worldCollections = [
      ["actors", "Akteure"], ["items", "Gegenstände"], ["journal", "Journale"],
      ["tables", "Würfeltabellen"], ["scenes", "Szenen"], ["macros", "Makros"]
    ];
    let processedSinceYield = 0;
    const addAndYield = async (doc, source, packName="") => {
      add(doc, source, packName);
      processedSinceYield++;
      if (processedSinceYield >= 250) {
        processedSinceYield = 0;
        this.progress(`Indexiere Dokumente … ${this.docs.length} Einträge`);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    };

    this.progress("Indexiere Weltdokumente …");
    for (const [key,label] of worldCollections) {
      const collection = game[key];
      for (const doc of collection?.contents ?? []) await addAndYield(doc, `Welt · ${label}`);
    }

    const packs = Array.from(game.packs ?? []).filter(pack => pack.visible);
    const batchSize = 3;
    this.progress(`Lese ${packs.length} zugängliche Kompendien …`);

    // Load a few packs at a time: faster than serial loading without launching
    // an unbounded number of large compendium reads at once.
    for (let offset = 0; offset < packs.length; offset += batchSize) {
      const batch = packs.slice(offset, offset + batchSize);
      const loaded = await Promise.all(batch.map(async pack => {
        try {
          return { pack, documents: await pack.getDocuments() };
        } catch (error) {
          this.packErrors.push(`${pack.collection}: ${error.message}`);
          console.warn(`${MODULE_ID} | Kompendium nicht lesbar: ${pack.collection}`, error);
          return { pack, documents: [] };
        }
      }));

      for (const { pack, documents } of loaded) {
        const packName = pack.metadata?.label || pack.collection;
        for (const doc of documents) await addAndYield(doc, "Kompendium", packName);
      }

      const completed = Math.min(offset + batch.length, packs.length);
      this.progress(`Kompendien indexiert: ${completed}/${packs.length} · ${this.docs.length} Einträge`);
      // Yield to the browser between batches so the Foundry interface remains responsive.
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    if (generation !== this.generation) return this.docs;

    this.vocabulary = Array.from(this.wordIndex.keys());
    this.ready = true;
    this.lastBuilt = Date.now();
    this.progress(`Index bereit: ${this.docs.length} Einträge aus Welt und Kompendien.`);
    return this.docs;
  }

  countOccurrences(text, term) {
    let count = 0;
    let position = 0;
    while ((position = text.indexOf(term, position)) !== -1) {
      count++;
      position += term.length;
    }
    return count;
  }

  async search(query) {
    await this.build();
    const terms = query.toLocaleLowerCase("de").trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];

    // Find candidate documents through the inverted word index. Searching for
    // a substring inside a word is supported; short or punctuated terms fall
    // back to a full scan to preserve the original search behaviour.
    const candidateSets = terms.map(term => {
      if (term.length < 3 || !/^[\p{L}\p{N}]+$/u.test(term)) return null;
      const matches = new Set();
      for (const word of this.vocabulary) {
        if (!word.includes(term)) continue;
        for (const docId of this.wordIndex.get(word) ?? []) matches.add(docId);
      }
      return matches;
    }).filter(set => set !== null);

    let candidateIds;
    if (candidateSets.length) {
      candidateSets.sort((a, b) => a.size - b.size);
      const smallest = candidateSets[0];
      candidateIds = [];
      for (const docId of smallest) {
        if (candidateSets.every(set => set.has(docId))) candidateIds.push(docId);
      }
    } else {
      candidateIds = this.docs.map((_, docId) => docId);
    }

    const phrase = terms.join(" ");
    const hits = [];
    for (const docId of candidateIds) {
      const doc = this.docs[docId];
      if (!terms.every(term => doc.haystack.includes(term))) continue;
      const name = doc.name.toLocaleLowerCase("de");
      let score = name === phrase ? 100 : 0;
      if (name.startsWith(phrase)) score += 35;
      if (name.includes(phrase)) score += 20;
      score += terms.reduce((total, term) => total + this.countOccurrences(doc.haystack, term), 0);
      hits.push({ ...doc, score });
    }

    return hits.sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS);
  }

  invalidate() {
    this.generation++;
    this.ready = false;
    this.docs = [];
    this.wordIndex = new Map();
    this.vocabulary = [];
    this.packErrors = [];
    this.progress("Suchindex veraltet – wird beim nächsten Suchlauf neu aufgebaut.");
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
    setStatus(index?.statusMessage || "Gib einen Suchbegriff ein.");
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

  // Build once as soon as the world is ready. The window and the first search
  // can open while this runs; search() will await this same build promise.
  index.build().catch(error => {
    console.error(`${MODULE_ID} | Initialer Suchindex konnte nicht aufgebaut werden`, error);
    ui.notifications?.warn("Das Weiße Auge konnte den Suchindex nicht vollständig aufbauen. Bitte Konsole prüfen oder den Index im Suchfenster aktualisieren.");
  });

  const invalidateHooks = [
    "createActor", "updateActor", "deleteActor",
    "createItem", "updateItem", "deleteItem",
    "createJournalEntry", "updateJournalEntry", "deleteJournalEntry",
    "createJournalEntryPage", "updateJournalEntryPage", "deleteJournalEntryPage",
    "createRollTable", "updateRollTable", "deleteRollTable",
    "createScene", "updateScene", "deleteScene",
    "createMacro", "updateMacro", "deleteMacro",
    "createCompendium", "updateCompendium", "deleteCompendium",
    "createCompendiumDocument", "updateCompendiumDocument", "deleteCompendiumDocument"
  ];
  for (const hookName of invalidateHooks) {
    Hooks.on(hookName, () => index.invalidate());
  }
  console.info(`${MODULE_ID} | V14 bereit. Suchindex wird im Hintergrund aufgebaut. Tastenkombination im Spiel unter Einstellungen > Modul-Einstellungen > Das Weiße Auge festlegen.`);
});
