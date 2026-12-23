// OpenWeatherMap widget. The city, the API key, the forecast mode and the
// visibility all come from the settings menu; the bundled defaults keep the
// original behaviour, and the forecast is off unless it is asked for.

function weatherSettings() {
    return Settings.get().widgets.weather;
}

function updateWeatherVisibility() {
    document.getElementById("weather-widget").hidden = !weatherSettings().enabled;
}

/**
 * Returns the coordinates to query. The settings store keeps the coordinates
 * of the last resolved city, so the lookup only happens for a brand new city
 * name (or for the original default, which has no coordinates yet).
 */
async function weatherCoordinates() {
    const { city, lat, lon } = weatherSettings();
    if (lat !== null && lon !== null) return { lat, lon };

    const results = await fetch(
        `https://api.openweathermap.org/geo/1.0/direct?q=${encodeURIComponent(
            city,
        )}&limit=1&appid=${encodeURIComponent(weatherSettings().apiKey)}`,
    ).then((response) => {
        if (!response.ok) throw new Error(`City lookup failed (${response.status})`);
        return response.json();
    });

    if (!results.length) throw new Error(`No city called "${city}" was found`);

    const match =
        results.find(
            (result) => result.name.toLowerCase() === city.toLowerCase(),
        ) ?? results[0];

    // Remember it so the next page load skips the lookup. Failing to is no
    // reason to go without the weather.
    try {
        await Settings.set({
            widgets: {
                weather: { city: match.name, lat: match.lat, lon: match.lon },
            },
        });
    } catch (error) {
        console.warn("Could not remember the city:", error);
    }

    return { lat: match.lat, lon: match.lon };
}

// --- fetching, at most once every ten minutes -------------------------------
// Every tab shares one copy of the last answer in localStorage, so opening a
// new tab does not ask again for weather that is a minute old.

const WEATHER_FRESH_MS = 10 * 60 * 1000;
// How old an answer may be and still stand in for one that failed to arrive.
const WEATHER_STALE_MS = 60 * 60 * 1000;

function readWeatherCache(kind, url) {
    try {
        const cached = JSON.parse(localStorage.getItem(`startpage.${kind}`));
        // An answer for another city or key is no answer, and neither is one
        // from the future, which only means the clock has been set back.
        const usable = cached?.url === url && cached.at <= Date.now();
        return usable ? cached : null;
    } catch {
        return null;
    }
}

/** One OpenWeatherMap answer and when it was fetched. `kind` is the endpoint. */
async function fetchWeather(kind, { lat, lon }) {
    const { apiKey } = weatherSettings();
    const url = `https://api.openweathermap.org/data/2.5/${kind}?lat=${lat}&lon=${lon}&appid=${encodeURIComponent(apiKey)}&units=metric`;

    const cached = readWeatherCache(kind, url);
    const age = cached ? Date.now() - cached.at : Infinity;
    if (age < WEATHER_FRESH_MS) return cached;

    try {
        const data = await fetch(url).then((response) => response.json());
        // A number from one endpoint and a string from the other.
        if (String(data.cod) !== "200") {
            throw new Error(data.message || "Weather unavailable");
        }
        const answer = { url, at: Date.now(), data };
        try {
            localStorage.setItem(`startpage.${kind}`, JSON.stringify(answer));
        } catch {
            // No room, or storage is blocked: the next tab asks again.
        }
        return answer;
    } catch (error) {
        // A dropped connection is no reason to blank weather that still holds.
        if (age < WEATHER_STALE_MS) return cached;
        throw error;
    }
}

// Which update is the current one: an answer that arrives after a newer update
// has started, for another city say, is not drawn over it.
let weatherRun = 0;
// When the weather on screen was fetched, 0 if some of it is missing.
let weatherShownAt = 0;

async function updateWeatherWidget() {
    const run = ++weatherRun;
    if (!weatherSettings().enabled) return;

    let place;
    let shownAt = 0;
    try {
        place = await weatherCoordinates();
        if (run !== weatherRun) return;
        const { at, data } = await fetchWeather("weather", place);
        if (run !== weatherRun) return;

        const temp = Math.round(data.main.temp);
        const icon = data.weather[0].icon;
        const description = data.weather[0].description;

        document.getElementById("weather-location").textContent = data.name;
        document.getElementById("weather-temp").textContent =
            `${temp}°C - ${description}`;
        document.getElementById("weather-icon").src =
            `https://openweathermap.org/img/wn/${icon}.png`;
        document.getElementById("weather-icon").alt = description;
        shownAt = at;
    } catch (err) {
        if (run !== weatherRun) return;
        document.getElementById("weather-location").textContent =
            "Weather unavailable";
        console.error("Weather error:", err);
    }

    const forecastAt = await updateWeatherForecast(place, run);
    if (run === weatherRun) weatherShownAt = Math.min(shownAt, forecastAt);
}

/** Brings a tab that has been left open up to date, once it is being looked at. */
function refreshWeather() {
    if (document.hidden) return;
    if (Date.now() - weatherShownAt < WEATHER_FRESH_MS) return;
    updateWeatherWidget();
}

// --- opt-in forecast --------------------------------------------------------

function forecastIcon(icon) {
    const img = document.createElement("img");
    img.className = "wf-icon";
    img.src = `https://openweathermap.org/img/wn/${icon}.png`;
    img.alt = "";
    return img;
}

/** One forecast entry: a label, the icon, and the temperature text. */
function forecastCell(label, icon, temp) {
    const cell = document.createElement("span");
    cell.className = "wf-item";
    const name = document.createElement("span");
    name.textContent = label;
    const degrees = document.createElement("span");
    degrees.textContent = temp;
    cell.append(name, icon, degrees);
    return cell;
}

/**
 * The wall-clock instant for a forecast step, i.e. the forecast's UTC instant
 * shifted by the city's timezone offset. Reading its UTC fields then gives the
 * time and date the city itself is on, whatever the browser's own timezone.
 */
function cityClock(dt, timezone) {
    return new Date((dt + timezone) * 1000);
}

const pad = (number) => String(number).padStart(2, "0");

/** The next twelve hours as four three-hour steps: time, icon, temperature. */
function hourForecast(steps, timezone) {
    return steps.slice(0, 4).map((step) => {
        const at = cityClock(step.dt, timezone);
        const label = `${pad(at.getUTCHours())}:00`;
        return forecastCell(label, forecastIcon(step.weather[0].icon), `${Math.round(step.main.temp)}°`);
    });
}

/** The next three calendar days: weekday, icon, low over high. */
function dayForecast(steps, timezone) {
    const days = [];
    for (const step of steps) {
        const at = cityClock(step.dt, timezone);
        const key = `${at.getUTCFullYear()}-${at.getUTCMonth() + 1}-${at.getUTCDate()}`;
        // A row for the city's local calendar day, which starts at UTC midnight
        // of the shifted instant and so is simply the shifted date string.
        const day = days[days.length - 1];
        if (day && day.key === key) day.steps.push(step);
        else days.push({ key, steps: [step] });
    }

    const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return days.slice(0, 3).map((day) => {
        const first = cityClock(day.steps[0].dt, timezone);
        const lows = day.steps.map((step) => step.main.temp_min);
        const highs = day.steps.map((step) => step.main.temp_max);
        // The icon near the middle of the day says the most about it.
        const icon = day.steps[Math.floor(day.steps.length / 2)].weather[0].icon;
        const label = names[first.getUTCDay()];
        const temp = `${Math.round(Math.min(...lows))}°/${Math.round(Math.max(...highs))}°`;
        return forecastCell(label, forecastIcon(icon), temp);
    });
}

/**
 * Draws the opt-in forecast under the current weather. "off" (the default)
 * does nothing at all, so a tab that never asks for it never calls the
 * forecast API. Errors just hide the row; they must not disturb the current
 * conditions already on screen. Returns when the forecast was fetched, or 0 if
 * it could not be.
 */
async function updateWeatherForecast(place, run) {
    const mode = weatherSettings().forecast;
    const host = document.getElementById("weather-forecast");
    if (!host) return Infinity;

    if (mode === "off") {
        host.hidden = true;
        host.replaceChildren();
        return Infinity;
    }

    try {
        if (!place) throw new Error("The city is not known");
        const { at, data } = await fetchWeather("forecast", place);
        // The settings may have moved on while the request was out; a stale
        // answer must not re-draw a row the user just turned off.
        if (run !== weatherRun) return 0;

        const steps = data.list ?? [];
        const timezone = data.city?.timezone ?? 0;
        const cells = mode === "hours" ? hourForecast(steps, timezone) : dayForecast(steps, timezone);
        host.replaceChildren(...cells);
        host.hidden = false;
        return at;
    } catch (err) {
        if (run !== weatherRun) return 0;
        console.warn("Forecast error:", err);
        host.hidden = true;
        host.replaceChildren();
        return 0;
    }
}

// Only refetch when something the widget actually depends on changed.
const weatherFingerprint = (state) => JSON.stringify(state.widgets.weather);
let lastWeatherState = "";

Settings.ready.then(() => {
    lastWeatherState = weatherFingerprint(Settings.get());
    updateWeatherVisibility();
    updateWeatherWidget();
    // Both only look at the time unless the weather on screen is due.
    setInterval(refreshWeather, 60000);
    document.addEventListener("visibilitychange", refreshWeather);
});

Settings.subscribe((state) => {
    const fingerprint = weatherFingerprint(state);
    if (fingerprint === lastWeatherState) return;
    lastWeatherState = fingerprint;

    updateWeatherVisibility();
    updateWeatherWidget();
});
