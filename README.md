# Das Weiße Auge – Foundry VTT V14

**Version:** 0.2.4

## Bedienung
- Standard-Tastenkürzel: `Alt+Shift+K`. Frei aufnehmbar direkt in **Einstellungen → Modul-Einstellungen → Das Weiße Auge → Tastenkombination einstellen**.
- Kleines Suchfenster mit Eingabe oben und Ergebnissen darunter.
- Suche starten mit Enter oder dem Pfeil-Button.
- Escape schließt das Fenster.
- Wiki Aventurica kann über die Checkbox ein- und ausgeschaltet werden.
- „Index aktualisieren“ liest die zugänglichen Foundry-Kompendien erneut ein.

## Durchsuchte Inhalte
- Weltdokumente: Actors, Items, Journale, Rolltables, Szenen und Makros.
- Alle sichtbaren/zugänglichen Kompendium-Packs aus dem System und installierten Modulen/Add-ons.
- Wiki Aventurica über die MediaWiki-API.

Kompendien werden vollständig mit `CompendiumCollection.getDocuments()` gelesen und nicht nur anhand ihrer Titel durchsucht. Der erste Indexaufbau kann bei vielen oder großen Kompendien entsprechend dauern.

## Installation
1. ZIP entpacken.
2. Ordner `das-weisse-auge` nach `FoundryVTT/Data/modules/` kopieren.
3. Foundry V14 neu starten.
4. Modul in der Welt aktivieren.
5. `Strg+K` drücken.

## Hinweise zum Prototyp
- Der Suchindex liegt zunächst im Arbeitsspeicher des jeweiligen Clients. Er wird beim ersten Suchlauf aufgebaut.
- Für die Sicherheit werden lokale Dokumente nur indexiert, wenn der aktuelle Benutzer mindestens Observer-Rechte hat; Kompendien werden nur verarbeitet, wenn Foundry sie als sichtbar ausweist.
- Inhalte aus Wiki Aventurica werden nicht lokal kopiert; Suchauszüge und Links kommen live von der externen API.
- Die Suchabfrage läuft beim Drücken von Enter, nicht bei jedem Tastendruck, damit nicht bei jeder Eingabe erneut alle Kompendien geladen werden.
- Große Packs können den ersten Aufbau verlangsamen. Eine inkrementelle, persistente Indexierung ist ein sinnvoller nächster Schritt.
- Vor produktivem Einsatz bitte mit GM- und Spieler-Accounts testen, insbesondere bei Journalseiten und System-spezifischen Dokumentfeldern.
- Das Modul ist ein Entwicklungsprototyp; es wurde hier nicht in einer laufenden Foundry-V14-Installation ausgeführt.

## Lizenz / Quellen
Keine Regeltexte oder Wiki-Artikel werden mitgeliefert. Wiki Aventurica wird nur live abgefragt. Lizenz- und Quellenbedingungen sind vor einer Veröffentlichung zu prüfen:
https://de.wiki-aventurica.de/wiki/Wiki_Aventurica:Lizenzbestimmungen


## Fehlerbehebung Tastenkürzel in 0.2.1
Die Keybinding-Registrierung wurde in den Foundry-`init`-Hook verschoben. Die Browser-Konsole der Version 0.2.0 zeigte, dass Foundry eine Registrierung nach `init` ausdrücklich zurückweist. Das Standardkürzel ist jetzt `Alt+Shift+K`; es kann jederzeit über die Foundry-Steuerung angepasst werden.


## Version 0.2.2 – Tastenauswahl direkt in den Modul-Einstellungen
- Die allgemeine Foundry-Keybinding-Registrierung wurde entfernt.
- Unter Einstellungen → Modul-Einstellungen gibt es jetzt „Tastenkombination einstellen“.
- Dort kann man auf „Tastenkombination aufnehmen“ klicken und die gewünschte Taste oder Kombination direkt drücken.
- Die Auswahl wird als Client-Einstellung gespeichert, also individuell je Benutzer/Browser.
- Escape bricht eine laufende Aufnahme ab; ein Standard-Reset ist vorhanden.
- Das Suchfenster öffnet sich über einen eigenen Tastatur-Listener. Eingabefelder und editierbare Bereiche werden ignoriert.


## Version 0.2.4 – Fix für das Einstellungsfenster
Das Tastenkürzel-Untermenü war in V14 nicht anklickbar, weil der `ApplicationV2`-Untertyp zwar `_renderHTML`, aber nicht `_replaceHTML` implementiert hatte. Version 0.2.4 ergänzt `_replaceHTML`, das das erzeugte Einstellungsfenster in den Application-Content einsetzt.


## Version 0.2.4 – Foundry-native result opening and branding
- New silver-and-blue plaque logo; the Discord mark is not part of this visual identity.
- Local result titles are buttons, not anchors. Clicking them resolves the Foundry UUID and opens the document sheet inside the current Foundry workspace; it does not call `window.open`.
- External Wiki Aventurica article links open the corresponding Wiki article in a separate browser tab.
- The MediaWiki API URL now uses Wiki Aventurica's `/de/api.php` endpoint (instead of `/api.php`). A CORS/API failure displays a direct Wiki search-page link as fallback.
- Removed the premature ApplicationV2 `bringToFront()` call; the window is rendered and awaited normally.
