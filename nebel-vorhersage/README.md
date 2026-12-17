# Nebel-Vorhersage Card für Home Assistant

Eine Lovelace-Karte, die die **stündliche Nebelwahrscheinlichkeit** aus der
DWD-Integration (`fl550/dwd_weather`) anzeigt – inklusive:

- aktueller/next-stündiger Nebelwahrscheinlichkeit mit Risikostufe
- Zeitfenster mit erhöhtem Nebelrisiko (ab konfigurierbarem Schwellenwert)
- Balkendiagramm der nächsten Stunden (Hover zeigt Temperatur, Taupunktabstand, Sichtweite)
- optionalem „Jetzt“-Block aus den DWD-Sensoren
- Fallback: berechnet einen Nebel-Index aus Taupunktabstand, Sichtweite und Wind,
  falls DWD für einzelne Stunden keine `fog_probability` liefert

## Installation

### Bereits in Home Assistant eingerichtet

Die Karte ist auf deiner Instanz bereits als **Inline-Modul-Ressource** registriert
und das Dashboard **Nebel** (`/nebel-vorhersage`) wurde angelegt. Als Datenquelle
ist aktuell `weather.forecast_home` (met.no) konfiguriert. Da met.no keine
`fog_probability` liefert, berechnet die Karte den Nebel-Index aus Taupunkt
(aus Temperatur und Luftfeuchte abgeleitet), Wind und dem Wetterzustand `fog`.

Eine DWD-Integration ist auf der Instanz derzeit nicht installiert. Sobald du
`fl550/dwd_weather` über HACS installiert hast, kannst du im Dashboard einfach
`weather_entity` auf deine DWD-Entität umstellen – dann wird `fog_probability`
direkt verwendet.

### Manuelle Installation (falls gewünscht)

1. Datei `nebel-vorhersage-card.js` nach `/config/www/` kopieren.
2. In Home Assistant: **Einstellungen → Dashboards → Ressourcen → Ressource hinzufügen**
   - URL: `/local/nebel-vorhersage-card.js`
   - Typ: **JavaScript-Modul**
3. Karte ins Dashboard einfügen (siehe `dashboard-beispiel.yaml`):

```yaml
type: custom:nebel-vorhersage-card
title: Nebelvorhersage Dresden
weather_entity: weather.dwd_wetter_dresden
hours: 24
threshold: 40

# Optional – aktuelle DWD-Sensoren (in der DWD-Integration ggf. erst aktivieren)
# fog_probability_entity: sensor.fog_probability_dresden
# visibility_entity: sensor.visibility_dresden
# dew_point_entity: sensor.dew_point_dresden
# temperature_entity: sensor.temperature_dresden
```

## Konfiguration

| Option | Pflicht | Standard | Beschreibung |
|---|---|---|---|
| `weather_entity` | ja | – | DWD-Wetter-Entität mit stündlicher Vorhersage (`weather.dwd_wetter_...`) |
| `location_entity` | nein | – | Entität mit `latitude`/`longitude` (z. B. `person.paul`); der Ortsname wird per Reverse-Geocoding (BigDataCloud, mit localStorage-Cache) ermittelt und unter dem Titel angezeigt |
| `place_name` | nein | – | Ortsname fest setzen; überspringt das Reverse-Geocoding |
| `title` | nein | `Nebelvorhersage` | Überschrift der Karte |
| `hours` | nein | `12` | Anzahl der angezeigten Stunden |
| `threshold` | nein | `40` | Schwellenwert in %, ab dem eine Stunde als Nebelrisiko gilt |
| `fog_probability_entity` | nein | – | Aktueller DWD-Sensor für Nebelwahrscheinlichkeit (%) |
| `visibility_entity` | nein | – | Aktueller DWD-Sensor für Sichtweite |
| `dew_point_entity` | nein | – | Aktueller DWD-Sensor für Taupunkt |
| `temperature_entity` | nein | – | Aktueller DWD-Sensor für Temperatur |

## Hinweise

- Die Entitätsnamen der DWD-Integration hängen von deiner Station ab. Prüfe sie
  unter **Entwicklerwerkzeuge → Zustände** (z. B. nach `dwd` suchen).
- Die stündlichen DWD-Sensoren sind standardmäßig deaktiviert und müssen unter
  **Einstellungen → Geräte & Dienste → DWD → Entitäten** aktiviert werden.
- Die Karte nutzt `weather.get_forecasts` mit `type: hourly` und fällt bei
  älteren HA-Versionen auf das `forecast`-Attribut der Wetter-Entität zurück.
- Vorhersagedaten werden alle 15 Minuten aktualisiert.
