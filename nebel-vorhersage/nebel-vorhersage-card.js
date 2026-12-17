/**
 * Nebel-Vorhersage Card für Home Assistant
 * Version: 1.0.0
 *
 * Zeigt die stündliche Nebelwahrscheinlichkeit aus einer DWD-Wetter-Entität
 * (fl550/dwd_weather). Falls die stündliche Vorhersage keine
 * `fog_probability` enthält, wird ein Nebel-Index aus Temperatur,
 * Taupunkt, Sichtweite und Wind berechnet.
 *
 * Installation:
 *   1. Diese Datei nach /config/www/nebel-vorhersage-card.js kopieren
 *   2. Einstellungen → Dashboards → Ressourcen → /local/nebel-vorhersage-card.js
 *      als JavaScript-Modul hinzufügen
 *   3. Karte siehe dashboard-beispiel.yaml
 */

const CARD_VERSION = "1.0.0";

const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));

function asNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : parseFloat(String(value).replace(",", "."));
  return Number.isFinite(num) ? num : null;
}

function riskLevel(probability) {
  if (probability >= 75) return { label: "Sehr hoch", color: "#d32f2f" };
  if (probability >= 50) return { label: "Hoch", color: "#f57c00" };
  if (probability >= 25) return { label: "Mittel", color: "#fbc02d" };
  return { label: "Gering", color: "#42a5f5" };
}

/**
 * Taupunkt aus Temperatur und relativer Feuchte (Magnus-Formel).
 * Wird für Vorhersagen ohne dew_point-Feld benötigt (z. B. met.no).
 */
function dewPointFromHumidity(tempC, humidity) {
  if (tempC === null || humidity === null || humidity <= 0 || humidity > 100) return null;
  const a = 17.62;
  const b = 243.12;
  const gamma = Math.log(humidity / 100) + (a * tempC) / (b + tempC);
  return (b * gamma) / (a - gamma);
}

/**
 * Liefert die Nebelwahrscheinlichkeit in Prozent.
 * Bevorzugt `fog_probability` aus der DWD-Vorhersage. Fehlt diese,
 * wird ein heuristischer Index berechnet:
 *   - Taupunktabstand (T - Td) < 4 K  -> hohe Feuchte
 *   - Sichtweite < 5 km               -> trübe Luft
 *   - Wind (nur als Zusatzsignal, wenn keine Sichtweite vorhanden)
 *   Beide Hauptsignale gehen zu je 50 % ein (wie im Open-Meteo-Beispiel).
 * Ist die Wetterlage bereits als `fog` gemeldet, wird mindestens 85 % angenommen.
 */
function calculateFogProbability(item) {
  const direct = asNumber(item.fog_probability);
  if (direct !== null) {
    // DWD liefert teils 0..1, teils 0..100
    const percent = direct <= 1 ? direct * 100 : direct;
    return clamp(percent, 0, 100);
  }

  const isFogCondition =
    typeof item.condition === "string" && item.condition.toLowerCase().includes("fog");

  const temp = asNumber(item.temperature);
  const humidity = asNumber(item.humidity);
  let dew = asNumber(item.dew_point);
  if (dew === null && temp !== null && humidity !== null) {
    dew = dewPointFromHumidity(temp, humidity);
  }
  const visibility = asNumber(item.visibility);
  const wind = asNumber(item.wind_speed);

  const parts = [];

  if (temp !== null && dew !== null) {
    const spread = Math.max(0, temp - dew);
    parts.push({
      score: clamp(1 - spread / 4),
      weight: visibility !== null ? 0.5 : 0.75,
    });
  }

  if (visibility !== null) {
    parts.push({ score: clamp(1 - visibility / 5000), weight: 0.5 });
  } else if (wind !== null && parts.length > 0) {
    parts.push({ score: clamp(1 - wind / 15), weight: 0.25 });
  }

  let probability = null;
  if (parts.length > 0) {
    const weightSum = parts.reduce((sum, p) => sum + p.weight, 0);
    const value = parts.reduce((sum, p) => sum + p.score * p.weight, 0) / weightSum;
    probability = clamp(value * 100, 0, 100);
  }

  if (isFogCondition) {
    probability = Math.max(probability ?? 0, 85);
  }

  return probability;
}

function normalizeForecast(rawForecast) {
  const cutoff = Date.now() - 60 * 60 * 1000; // aktuelle Stunde behalten

  // DWD/HA liefern Sichtweite teils in km, teils in m. Anhand der
  // Größenordnung der gesamten Vorhersage vereinheitlichen auf Meter.
  const rawVisibilities = rawForecast
    .map((item) => asNumber(item.visibility))
    .filter((value) => value !== null);
  const visibilityInKm =
    rawVisibilities.length > 0 && Math.max(...rawVisibilities) <= 100;

  return rawForecast
    .map((item) => {
      const time = new Date(item.datetime);
      if (Number.isNaN(time.getTime())) return null;

      const temp = asNumber(item.temperature);
      const humidity = asNumber(item.humidity);
      let dew = asNumber(item.dew_point);
      if (dew === null && temp !== null && humidity !== null) {
        dew = dewPointFromHumidity(temp, humidity);
      }
      const rawVisibility = asNumber(item.visibility);
      const visibility =
        rawVisibility === null ? null : visibilityInKm ? rawVisibility * 1000 : rawVisibility;
      const prob = calculateFogProbability({ ...item, visibility, dew_point: dew });

      return {
        time,
        temp,
        dew,
        humidity,
        visibility,
        wind: asNumber(item.wind_speed),
        cloud: asNumber(item.cloud_coverage),
        precipitation: asNumber(item.precipitation),
        spread: temp !== null && dew !== null ? temp - dew : null,
        prob,
        condition: item.condition ?? null,
        source: asNumber(item.fog_probability) !== null ? "dwd" : "berechnet",
      };
    })
    .filter(Boolean)
    .filter((item) => item.time.getTime() >= cutoff)
    .sort((a, b) => a.time - b.time);
}

function pad(value) {
  return String(value).padStart(2, "0");
}

const WEATHER_CONDITIONS = {
  "clear-night": "Klar (Nacht)",
  clear: "Klar",
  sunny: "Sonnig",
  partlycloudy: "Teilweise bewölkt",
  cloudy: "Bewölkt",
  fog: "Nebel",
  hail: "Hagel",
  lightning: "Gewitter",
  "lightning-rainy": "Gewitter mit Regen",
  pouring: "Starkregen",
  rainy: "Regen",
  snowy: "Schnee",
  "snowy-rainy": "Schneeregen",
  windy: "Windig",
  "windy-variant": "Windig (böig)",
  exceptional: "Außergewöhnlich",
};

function weatherConditionLabel(condition) {
  if (!condition) return null;
  const key = String(condition).toLowerCase();
  return WEATHER_CONDITIONS[key] || condition;
}

/**
 * Allgemeines Wetter unabhängig vom Zustand "fog".
 * "fog" ersetzt bei met.no die eigentliche Wetterlage – aus Bewölkung und
 * Niederschlag wird deshalb abgeleitet, ob es z. B. bewölkt, klar oder regnerisch ist.
 */
function generalWeatherLabel(item) {
  const condition = item.condition ? String(item.condition).toLowerCase() : "";

  if (condition !== "fog" && condition) {
    return weatherConditionLabel(condition);
  }

  const precipitation = asNumber(item.precipitation);
  if (precipitation !== null && precipitation > 0.05) {
    const temp = asNumber(item.temperature ?? item.temp);
    return temp !== null && temp <= 0.5 ? "Schnee" : "Regen";
  }

  const cloud = asNumber(item.cloud_coverage ?? item.cloud);
  if (cloud !== null) {
    if (cloud >= 85) return "Bedeckt";
    if (cloud >= 50) return "Bewölkt";
    if (cloud >= 25) return "Teilweise bewölkt";
    if (cloud >= 10) return "Heiter";
    return "Klar";
  }

  return condition === "fog" ? "Nebel" : null;
}

function formatHour(date) {
  return `${pad(date.getHours())}:00`;
}

function formatTime(date) {
  const now = new Date();
  const sameDay =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();

  if (sameDay) return formatHour(date);
  return `${date.toLocaleDateString("de-DE", { weekday: "short" })} ${formatHour(date)}`;
}

function formatVisibility(meters) {
  if (meters === null) return "–";
  if (meters >= 1000) {
    return `${(meters / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} km`;
  }
  return `${Math.round(meters)} m`;
}

function formatNumber(value, unit = "", digits = 1) {
  if (value === null) return "–";
  return `${value.toLocaleString("de-DE", { maximumFractionDigits: digits })}${unit}`;
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

class NebelVorhersageCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._forecast = null;
    this._error = null;
    this._loading = false;
    this._lastFetch = 0;
    this._timer = null;
    this._config = null;
    this._hass = null;
    this._placeName = null;
    this._placeKey = null;
  }

  static getStubConfig() {
    return {
      title: "Nebelvorhersage",
      weather_entity: "weather.dwd_wetter",
      hours: 12,
      threshold: 40,
    };
  }

  setConfig(config) {
    if (!config || !config.weather_entity) {
      throw new Error("Bitte 'weather_entity' angeben (z. B. weather.dwd_wetter_...).");
    }

    this._config = {
      title: "Nebelvorhersage",
      hours: 12,
      threshold: 40,
      ...config,
    };
    this._forecast = null;
    this._error = null;
    this._lastFetch = 0;
    this._placeName = config.place_name ? String(config.place_name) : null;
    this._placeKey = null;

    if (this._hass) {
      this._fetchForecast();
      this._updatePlace();
    }
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;

    const stale = Date.now() - this._lastFetch > 15 * 60 * 1000;
    if (!this._loading && (this._forecast === null || stale)) {
      this._fetchForecast();
    }
    this._updatePlace();
  }

  connectedCallback() {
    this._timer = window.setInterval(() => this._fetchForecast(), 15 * 60 * 1000);
  }

  disconnectedCallback() {
    if (this._timer) window.clearInterval(this._timer);
    this._timer = null;
  }

  getCardSize() {
    return 5;
  }

  async _fetchForecast() {
    if (!this._hass || !this._config || this._loading) return;

    this._loading = true;
    this._error = null;
    this._render();

    try {
      const entityId = this._config.weather_entity;
      let forecast = await this._getHourlyForecast(entityId);

      if (!Array.isArray(forecast) || forecast.length === 0) {
        throw new Error(
          `Keine stündliche Vorhersage für ${entityId}. Ist die DWD-Wetter-Entität korrekt und liefert sie 'hourly'-Daten?`
        );
      }

      const normalized = normalizeForecast(forecast).slice(0, Number(this._config.hours) || 12);

      if (normalized.length === 0) {
        throw new Error("Die stündliche Vorhersage enthält keine zukünftigen Stunden.");
      }

      this._forecast = normalized;
      this._lastFetch = Date.now();
    } catch (err) {
      this._error = err?.message || String(err);
      this._forecast = null;
    } finally {
      this._loading = false;
      this._render();
    }
  }

  async _getHourlyForecast(entityId) {
    const serviceData = { entity_id: entityId, type: "hourly" };
    const extract = (response) => {
      if (!response) return null;
      const candidates = [
        response?.[entityId]?.forecast,
        response?.response?.[entityId]?.forecast,
        response?.forecast,
      ];
      return candidates.find((c) => Array.isArray(c)) || null;
    };

    // Neuer Weg: Service mit Rückgabewert (HA >= 2024.5)
    try {
      if (typeof this._hass.callService === "function") {
        const response = await this._hass.callService(
          "weather",
          "get_forecasts",
          serviceData,
          undefined,
          false,
          true
        );
        const forecast = extract(response);
        if (forecast) return forecast;
      }
    } catch (_err) {
      // Fallback unten
    }

    // Fallback: Websocket-Aufruf
    try {
      const response = await this._hass.callWS({
        type: "call_service",
        domain: "weather",
        service: "get_forecasts",
        service_data: serviceData,
        return_response: true,
      });
      const forecast = extract(response);
      if (forecast) return forecast;
    } catch (_err) {
      // Fallback unten
    }

    // Fallback: Attribut der Entity
    const entity = this._hass.states?.[entityId];
    if (Array.isArray(entity?.attributes?.forecast)) {
      return entity.attributes.forecast;
    }

    return null;
  }

  _stateNumber(entityId) {
    if (!entityId) return null;
    const state = this._hass?.states?.[entityId]?.state;
    return asNumber(state);
  }

  _stateVisibility(entityId) {
    if (!entityId) return null;
    const entity = this._hass?.states?.[entityId];
    const value = asNumber(entity?.state);
    if (value === null) return null;
    const unit = String(entity?.attributes?.unit_of_measurement || "").toLowerCase();
    if (unit === "km") return value * 1000;
    if (unit === "mi") return value * 1609.34;
    return value;
  }

  _updatePlace() {
    if (!this._config) return;

    if (this._config.place_name) {
      const name = String(this._config.place_name);
      if (this._placeName !== name) {
        this._placeName = name;
        this._render();
      }
      return;
    }

    const entityId = this._config.location_entity;
    if (!entityId) return;

    const attrs = this._hass?.states?.[entityId]?.attributes || {};
    const lat = asNumber(attrs.latitude);
    const lon = asNumber(attrs.longitude);
    if (lat === null || lon === null) return;

    const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
    if (this._placeKey === key) return;
    this._placeKey = key;
    this._resolvePlaceName(lat, lon, key);
  }

  async _resolvePlaceName(lat, lon, key) {
    const cacheKey = `nv-place:${key}`;

    try {
      const cached = JSON.parse(window.localStorage.getItem(cacheKey) || "null");
      if (cached?.name && Date.now() - cached.ts < 7 * 24 * 60 * 60 * 1000) {
        if (this._placeKey === key) {
          this._placeName = cached.name;
          this._render();
        }
        return;
      }
    } catch (_err) {
      // localStorage nicht verfügbar
    }

    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      const url =
        "https://api.bigdatacloud.net/data/reverse-geocode-client" +
        `?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=de`;
      const response = await fetch(url, { signal: controller.signal });
      window.clearTimeout(timeout);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const name = data.city || data.locality || data.principalSubdivision || data.countryName;
      if (!name) throw new Error("Kein Ortsname gefunden");

      try {
        window.localStorage.setItem(cacheKey, JSON.stringify({ name, ts: Date.now() }));
      } catch (_err) {
        // localStorage nicht verfügbar
      }

      if (this._placeKey === key) {
        this._placeName = name;
        this._render();
      }
    } catch (_err) {
      let fallback = null;
      const state = this._hass?.states?.[this._config.location_entity]?.state;
      if (state === "home") {
        fallback = this._hass?.states?.["zone.home"]?.attributes?.friendly_name || "Zuhause";
      } else if (typeof state === "string" && state.startsWith("zone.")) {
        fallback = this._hass?.states?.[state]?.attributes?.friendly_name || null;
      }
      if (this._placeKey === key) {
        this._placeName = fallback || "Standort";
        this._render();
      }
    }
  }

  _render() {
    if (!this._config) return;

    const title = escapeHtml(this._config.title);
    const threshold = Number(this._config.threshold) || 40;

    if (this._loading && !this._forecast) {
      this.shadowRoot.innerHTML = this._shell(
        title,
        `<div class="state"><div class="spinner"></div><span>Lade stündliche Nebelvorhersage …</span></div>`
      );
      return;
    }

    if (this._error) {
      this.shadowRoot.innerHTML = this._shell(
        title,
        `<div class="state error">
          <strong>Vorhersage nicht verfügbar</strong>
          <span>${escapeHtml(this._error)}</span>
        </div>`
      );
      return;
    }

    const forecast = this._forecast;
    if (!forecast || forecast.length === 0) {
      this.shadowRoot.innerHTML = this._shell(title, `<div class="state"><span>Keine Daten vorhanden.</span></div>`);
      return;
    }

    const first = forecast[0];
    const peak = forecast.reduce((best, item) =>
      (item.prob ?? -1) > (best.prob ?? -1) ? item : best
    );
    const peakProb = peak.prob ?? 0;
    const peakLevel = riskLevel(peakProb);
    const firstProb = first.prob ?? 0;

    const firstRiskIndex = forecast.findIndex((item) => (item.prob ?? 0) >= threshold);
    let summary;

    if (firstRiskIndex >= 0) {
      const firstRisk = forecast[firstRiskIndex];
      let lastRisk = firstRisk;
      for (let i = firstRiskIndex; i < forecast.length; i++) {
        if ((forecast[i].prob ?? 0) >= threshold) {
          lastRisk = forecast[i];
        } else {
          break;
        }
      }
      const start = formatTime(firstRisk.time);
      const end = formatTime(lastRisk.time);
      summary =
        start === end
          ? `Nebelrisiko ab <strong>${escapeHtml(start)}</strong>`
          : `Nebelrisiko ab <strong>${escapeHtml(start)}</strong> – voraussichtlich bis <strong>${escapeHtml(end)}</strong>`;
    } else {
      summary = `Kein erhöhtes Nebelrisiko (≥ ${threshold} %) in den nächsten ${forecast.length} Stunden`;
    }

    const weatherAttr = this._hass?.states?.[this._config.weather_entity]?.attributes || {};
    const attrVisibilityRaw = asNumber(weatherAttr.visibility);
    let attrVisibility = null;
    if (attrVisibilityRaw !== null) {
      const unit = String(weatherAttr.visibility_unit || "km").toLowerCase();
      attrVisibility =
        unit === "km" ? attrVisibilityRaw * 1000 : unit === "mi" ? attrVisibilityRaw * 1609.34 : attrVisibilityRaw;
    }

    const currentProb = this._stateNumber(this._config.fog_probability_entity);
    const currentVis = this._stateVisibility(this._config.visibility_entity) ?? attrVisibility;
    const currentDew = this._stateNumber(this._config.dew_point_entity) ?? asNumber(weatherAttr.dew_point);
    const currentTemp = this._stateNumber(this._config.temperature_entity) ?? asNumber(weatherAttr.temperature);
    const currentHumidity = asNumber(weatherAttr.humidity);

    const currentValues = [currentProb, currentVis, currentDew, currentTemp, currentHumidity];
    let currentBlock = "";
    if (currentValues.some((v) => v !== null)) {
      currentBlock = `
        <div class="current">
          <div class="current-title">Jetzt</div>
          <div class="metrics">
            ${currentProb !== null ? `<div class="metric"><span class="m-label">Nebelwahrsch.</span><span class="m-value">${formatNumber(currentProb, " %", 0)}</span></div>` : ""}
            ${currentTemp !== null ? `<div class="metric"><span class="m-label">Temperatur</span><span class="m-value">${formatNumber(currentTemp, " °C")}</span></div>` : ""}
            ${currentVis !== null ? `<div class="metric"><span class="m-label">Sichtweite</span><span class="m-value">${escapeHtml(formatVisibility(currentVis))}</span></div>` : ""}
            ${currentTemp !== null && currentDew !== null ? `<div class="metric"><span class="m-label">Taupunktabstand</span><span class="m-value">${formatNumber(Math.max(0, currentTemp - currentDew), " K", 1)}</span></div>` : ""}
            ${currentHumidity !== null ? `<div class="metric"><span class="m-label">Luftfeuchte</span><span class="m-value">${formatNumber(currentHumidity, " %", 0)}</span></div>` : ""}
          </div>
        </div>`;
    }

    const chartColumns = forecast
      .map((item) => {
        const prob = item.prob;
        const pct = prob === null ? 0 : clamp(prob, 0, 100);
        const level = riskLevel(pct);
        const weatherLabel = generalWeatherLabel(item);
        const tooltip = [
          formatTime(item.time),
          prob === null
            ? "Nebelwahrscheinlichkeit: –"
            : `Nebelwahrscheinlichkeit: ${Math.round(prob)} %${item.source === "berechnet" ? " (berechnet)" : ""}`,
          weatherLabel ? `Wetter: ${weatherLabel}` : null,
          item.condition === "fog" && weatherLabel && weatherLabel !== "Nebel"
            ? "Zustand: Nebel"
            : null,
          item.temp !== null ? `Temperatur: ${formatNumber(item.temp, " °C")}` : null,
          item.spread !== null ? `Taupunktabstand: ${formatNumber(item.spread, " K")}` : null,
          item.visibility !== null ? `Sichtweite: ${formatVisibility(item.visibility)}` : null,
        ]
          .filter(Boolean)
          .join("\n");

        return `
          <div class="column" title="${escapeHtml(tooltip)}">
            <div class="bar${item.source === "berechnet" ? " computed" : ""}" style="height:${pct.toFixed(1)}%;background-color:${level.color}"></div>
          </div>`;
      })
      .join("");

    const labelStep = forecast.length <= 8 ? 1 : forecast.length <= 12 ? 2 : 3;
    let lastLabelDay = null;
    const chartLabels = forecast
      .map((item) => {
        // Nur jede 2./3. Stunde beschriften, damit sich die Zeiten nicht überlappen.
        if (item.time.getHours() % labelStep !== 0) {
          return `<div class="label-col"></div>`;
        }

        const dayKey = item.time.toDateString();
        const showWeekday = dayKey !== lastLabelDay;
        lastLabelDay = dayKey;

        const label = formatHour(item.time);
        const date = item.time.toLocaleDateString("de-DE", { weekday: "short" });
        return `
          <div class="label-col">
            <div class="hour">${escapeHtml(label)}</div>
            <div class="weekday">${showWeekday ? escapeHtml(date) : "&nbsp;"}</div>
          </div>`;
      })
      .join("");

    const usesComputed = forecast.some((item) => item.source === "berechnet");

    const forecastTemps = forecast
      .map((item) => item.temp)
      .filter((value) => value !== null);
    const minTemp = forecastTemps.length > 0 ? Math.min(...forecastTemps) : null;
    const frostPossible = minTemp !== null && minTemp <= 0;

    const peakMetrics = `
      <div class="metrics">
        <div class="metric">
          <span class="m-label">Höchste Wahrsch.</span>
          <span class="m-value" style="color:${peakLevel.color}">${Math.round(peakProb)} %</span>
        </div>
        <div class="metric">
          <span class="m-label">Zeitpunkt</span>
          <span class="m-value">${escapeHtml(formatTime(peak.time))}</span>
        </div>
        ${peak.temp !== null ? `<div class="metric"><span class="m-label">Temperatur</span><span class="m-value">${formatNumber(peak.temp, " °C")}</span></div>` : ""}
        ${peak.spread !== null ? `<div class="metric"><span class="m-label">Taupunktabstand</span><span class="m-value">${formatNumber(peak.spread, " K")}</span></div>` : ""}
        ${peak.visibility !== null ? `<div class="metric"><span class="m-label">Sichtweite</span><span class="m-value">${escapeHtml(formatVisibility(peak.visibility))}</span></div>` : ""}
      </div>
      ${frostPossible ? `<div class="frost-hint">Tiefsttemperatur im Zeitraum: ${formatNumber(minTemp, " °C")} – Raureif möglich</div>` : ""}`;

    const content = `
      <div class="banner" style="border-color:${riskLevel(firstProb).color}">
        <div class="banner-main">
          <div class="banner-label">Nächste Stunde (${escapeHtml(formatTime(first.time))})${first.source === "berechnet" ? " · Wert berechnet" : ""}</div>
          <div class="banner-value" style="color:${riskLevel(firstProb).color}">
            ${Math.round(firstProb)} %
            <span class="badge" style="background:${riskLevel(firstProb).color}">${riskLevel(firstProb).label}</span>
          </div>
        </div>
        <div class="summary">${summary}</div>
      </div>

      ${currentBlock}

      <div class="chart-wrap">
        <div class="chart-title">Stündliche Nebelwahrscheinlichkeit</div>
        <div class="chart">
          <div class="plot">
            <div class="threshold" style="bottom:${threshold}%"><span>${threshold} %</span></div>
            ${chartColumns}
          </div>
          <div class="labels">${chartLabels}</div>
        </div>
        ${usesComputed ? `<div class="legend"><span class="legend-swatch"></span>Schraffiert = Nebelwahrscheinlichkeit berechnet (nicht mitgeliefert)</div>` : ""}
      </div>

      <div class="peak">
        <div class="peak-title">Stärkstes Nebelrisiko im Zeitraum</div>
        ${peakMetrics}
      </div>

      ${usesComputed ? `<div class="hint">Hinweis: Für einen Teil der Stunden liefert die Wetter-Entität keine <code>fog_probability</code>. Dort wird ein Nebel-Index aus Taupunktabstand (ggf. aus Temperatur und Luftfeuchte abgeleitet), Sichtweite, Wind und Wetterzustand berechnet.</div>` : ""}

      <details class="calc-info">
        <summary>Wie wird die Nebelwahrscheinlichkeit berechnet?</summary>
        <ul>
          <li>Wenn die Wetter-Entität <code>fog_probability</code> liefert (z. B. DWD), wird dieser Wert direkt übernommen.</li>
          <li>Sonst wird ein Nebel-Index berechnet. Der Taupunkt wird – falls nicht mitgeliefert – nach der Magnus-Formel aus Temperatur und relativer Luftfeuchte abgeleitet.</li>
          <li>Taupunktabstand: <code>max(0, 1 − (T − Td) / 4 K)</code> → 100 % bei 0 K, 0 % ab 4 K Abstand.</li>
          <li>Mit Sichtweite: 50 % Taupunktabstand + 50 % Sichtweite (<code>max(0, 1 − Sichtweite / 5 km)</code>).</li>
          <li>Ohne Sichtweite: 75 % Taupunktabstand + 25 % Wind (<code>max(0, 1 − Wind / 15 km/h)</code>).</li>
          <li>Meldet die Vorhersage den Zustand <code>fog</code>, wird mindestens 85 % angenommen.</li>
          <li>Das Ergebnis ist ein heuristischer Index, keine offizielle Wahrscheinlichkeitsprognose.</li>
        </ul>
      </details>
    `;

    this.shadowRoot.innerHTML = this._shell(title, content);
  }

  _shell(title, content) {
    return `
      <style>
        :host {
          --nv-card-bg: var(--ha-card-background, var(--card-background-color, #1c1c1c));
          --nv-text: var(--primary-text-color, #e1e1e1);
          --nv-muted: var(--secondary-text-color, #9e9e9e);
          --nv-border: var(--divider-color, rgba(127, 127, 127, 0.25));
          --nv-accent: var(--primary-color, #03a9f4);
          --chart-height: 150px;
        }

        ha-card {
          display: block;
          background: var(--nv-card-bg);
          color: var(--nv-text);
          border-radius: var(--ha-card-border-radius, 12px);
          border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, transparent);
          padding: 16px;
          box-sizing: border-box;
          font-family: var(--paper-font-body1_-_font-family, "Roboto", sans-serif);
        }

        .header {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 12px;
        }

        .title-block {
          display: flex;
          flex-direction: column;
          gap: 2px;
          min-width: 0;
        }

        .title {
          font-size: 1.05rem;
          font-weight: 500;
        }

        .place {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          font-size: 0.76rem;
          color: var(--nv-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .place svg {
          width: 13px;
          height: 13px;
          flex: 0 0 auto;
          opacity: 0.85;
        }

        .version {
          font-size: 0.65rem;
          color: var(--nv-muted);
          flex: 0 0 auto;
        }

        .banner {
          border-left: 4px solid var(--nv-accent);
          background: color-mix(in srgb, var(--nv-accent) 8%, transparent);
          border-radius: 8px;
          padding: 10px 12px;
          margin-bottom: 12px;
        }

        .banner-label {
          font-size: 0.78rem;
          color: var(--nv-muted);
        }

        .banner-value {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 1.7rem;
          font-weight: 600;
          line-height: 1.2;
        }

        .badge {
          display: inline-block;
          padding: 2px 8px;
          border-radius: 999px;
          color: #fff;
          font-size: 0.7rem;
          font-weight: 600;
          letter-spacing: 0.02em;
        }

        .summary {
          margin-top: 4px;
          font-size: 0.85rem;
          color: var(--nv-text);
        }

        .current,
        .peak {
          border: 1px solid var(--nv-border);
          border-radius: 8px;
          padding: 10px 12px;
          margin-bottom: 12px;
        }

        .current-title,
        .peak-title,
        .chart-title {
          font-size: 0.8rem;
          font-weight: 500;
          color: var(--nv-muted);
          margin-bottom: 8px;
        }

        .metrics {
          display: flex;
          flex-wrap: wrap;
          gap: 16px;
        }

        .metric {
          display: flex;
          flex-direction: column;
          gap: 2px;
          min-width: 90px;
        }

        .m-label {
          font-size: 0.68rem;
          color: var(--nv-muted);
          text-transform: uppercase;
          letter-spacing: 0.03em;
        }

        .m-value {
          font-size: 0.95rem;
          font-weight: 500;
        }

        .chart-wrap {
          margin-bottom: 12px;
        }

        .chart {
          display: flex;
          flex-direction: column;
        }

        .plot {
          position: relative;
          display: flex;
          align-items: flex-end;
          gap: 3px;
          height: var(--chart-height);
        }

        .threshold {
          position: absolute;
          left: 0;
          right: 0;
          height: 0;
          border-top: 1px dashed var(--nv-muted);
          opacity: 0.55;
          pointer-events: none;
          z-index: 2;
        }

        .threshold span {
          position: absolute;
          right: 0;
          top: -14px;
          font-size: 0.6rem;
          color: var(--nv-muted);
          background: var(--nv-card-bg);
          padding: 0 2px;
        }

        .column {
          flex: 1 1 0;
          min-width: 0;
          height: 100%;
          display: flex;
          align-items: flex-end;
          justify-content: center;
        }

        .bar {
          width: 100%;
          max-width: 26px;
          min-height: 2px;
          border-radius: 4px 4px 0 0;
          transition: height 0.3s ease;
          opacity: 0.9;
        }

        .bar.computed {
          background-image: repeating-linear-gradient(
            45deg,
            rgba(255, 255, 255, 0.35) 0 3px,
            transparent 3px 7px
          );
        }

        .legend {
          display: flex;
          align-items: center;
          gap: 6px;
          margin-top: 6px;
          font-size: 0.66rem;
          color: var(--nv-muted);
        }

        .legend-swatch {
          width: 14px;
          height: 10px;
          border-radius: 2px;
          background-color: var(--nv-accent);
          background-image: repeating-linear-gradient(
            45deg,
            rgba(255, 255, 255, 0.35) 0 3px,
            transparent 3px 7px
          );
        }

        .labels {
          display: flex;
          gap: 3px;
          margin-top: 4px;
        }

        .label-col {
          flex: 1 1 0;
          min-width: 0;
          display: flex;
          flex-direction: column;
          align-items: center;
        }

        .hour {
          font-size: 0.68rem;
          color: var(--nv-text);
          white-space: nowrap;
        }

        .weekday {
          font-size: 0.6rem;
          color: var(--nv-muted);
          white-space: nowrap;
        }

        .hint {
          font-size: 0.7rem;
          color: var(--nv-muted);
          line-height: 1.4;
        }

        .calc-info {
          margin-top: 8px;
          font-size: 0.7rem;
          color: var(--nv-muted);
          line-height: 1.45;
        }

        .calc-info summary {
          cursor: pointer;
          font-weight: 500;
          color: var(--nv-text);
          opacity: 0.85;
        }

        .calc-info ul {
          margin: 6px 0 0;
          padding-left: 16px;
        }

        .calc-info li {
          margin-bottom: 3px;
        }

        .calc-info code {
          font-size: 0.68rem;
          opacity: 0.9;
        }

        .frost-hint {
          margin-top: 8px;
          padding-top: 8px;
          border-top: 1px solid var(--nv-border);
          font-size: 0.76rem;
          color: var(--nv-text);
          opacity: 0.9;
        }

        .state {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          padding: 24px 8px;
          color: var(--nv-muted);
          font-size: 0.85rem;
          text-align: center;
        }

        .state.error {
          color: var(--error-color, #f44336);
        }

        .spinner {
          width: 22px;
          height: 22px;
          border: 2px solid var(--nv-border);
          border-top-color: var(--nv-accent);
          border-radius: 50%;
          animation: spin 0.9s linear infinite;
        }

        @keyframes spin {
          to {
            transform: rotate(360deg);
          }
        }
      </style>

      <ha-card>
        <div class="header">
          <div class="title-block">
            <div class="title">${title}</div>
            ${this._placeName ? `<div class="place"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg><span>${escapeHtml(this._placeName)}</span></div>` : ""}
          </div>
          <div class="version">v${CARD_VERSION}</div>
        </div>
        ${content}
      </ha-card>
    `;
  }
}

customElements.define("nebel-vorhersage-card", NebelVorhersageCard);

window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === "nebel-vorhersage-card")) {
  window.customCards.push({
    type: "nebel-vorhersage-card",
    name: "Nebel-Vorhersage",
    description:
      "Stündliche Nebelwahrscheinlichkeit aus der DWD-Integration mit Taupunktabstand und Sichtweite.",
    preview: true,
  });
}

console.info(
  `%c NEBEL-VORHERSAGE-CARD %c v${CARD_VERSION} `,
  "background:#42a5f5;color:#fff;font-weight:bold;border-radius:4px 0 0 4px;padding:2px 4px",
  "background:#222;color:#fff;border-radius:0 4px 4px 0;padding:2px 4px"
);
