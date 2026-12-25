# ALL-IN GESCHÄTZT

Schätzquiz trifft Poker, für 2 bis 10 Spieler im Browser. Nur Spielgeld.

**Spielen:** https://kaelza1337.github.io/all-in-geschaetzt/

## Aufbau

- `js/engine.js`: Regeln (Grundeinsatz, Boss, Side Pots, Auszahlung), ohne DOM und Netzwerk
- `js/timing.js`: alle Zeiten (Schätzen, Boss, Antworten, Auflösung)
- `js/room.js`: Raum auf dem Gerät des Hosts (Mitglieder, Uhr, Speichern)
- `js/net.js`: Verbindung über PeerJS (WebRTC)
- `js/relay.js`: verschlüsselter Ersatzweg über offene MQTT-Server, falls keine Direktverbindung klappt
- `js/ui.js`, `js/fx.js`, `js/sound.js`: Oberfläche, Effekte, Klänge
- `questions.json`: Fragen, nur der Host lädt sie

Kein Build-Schritt. Lokal starten: `python3 -m http.server`, dann `http://localhost:8000` öffnen.

## Tests

- Regeln und Bot-Partien: `node --test tests/engine.test.mjs tests/room.test.mjs`
- Browser: `node tests/e2e.mjs` und `node tests/host-wechsel.mjs tab|schlaf|geht|rebuy|zeit` (brauchen `playwright` und `peer`)

Fremde Bestandteile: PeerJS (MIT), qrcode-generator (MIT), Limelight und Barlow (SIL OFL).
