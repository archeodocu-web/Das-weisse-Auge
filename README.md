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

<img width="3440" height="1440" alt="grafik" src="https://github.com/user-attachments/assets/97cdd058-b246-48a2-afcb-6a68db18d889" />

