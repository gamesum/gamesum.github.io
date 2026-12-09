// npm run build && node functions/test_weather.js — weather, offline:
// recorded api.weather.gov responses in test/fixtures, no network.
const assert = require("assert");
const path = require("path");
const fx = (f) => require(path.join(__dirname, "test", "fixtures", f));
const clone = (j) => JSON.parse(JSON.stringify(j));

const { parseAlerts, alertForHouse, isSnowingNow, placeFromPoints, ALERT_EVENTS, alertsUrl } = require("./lib/weather.js");

const NOW = Date.parse("2026-12-08T20:30:00-08:00");   // when the samples were recorded

// ── Alert mapping ────────────────────────────────────────────────────────────
const recorded = fx("nws_alerts_active.json");
assert.strictEqual(recorded.features.length, 4);
assert.deepStrictEqual(parseAlerts(recorded, NOW), [], "advisories are not warnings");
assert.deepStrictEqual(parseAlerts(null, NOW), []);
assert.strictEqual(ALERT_EVENTS["Winter Weather Advisory"], undefined);
assert.ok(alertsUrl().includes("Tornado%20Warning") && alertsUrl().startsWith("https://api.weather.gov/alerts/active?"));

// The same messages as if they were warnings. #2 covers WAZ048, in force now.
const asWarning = (event, i = 2) => {
  const j = clone(recorded);
  j.features[i].properties.event = event;
  return j;
};
{
  const a = parseAlerts(asWarning("Winter Storm Warning"), NOW);
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].kind, "winterStorm");
  assert.deepStrictEqual(a[0].ugc, ["WAZ048"]);
  for (const [ev, kind] of [["Blizzard Warning", "winterStorm"], ["Ice Storm Warning", "winterStorm"],
    ["Tornado Warning", "tornado"], ["Severe Thunderstorm Warning", "thunderstorm"]]) {
    assert.strictEqual(parseAlerts(asWarning(ev), NOW)[0].kind, kind, ev);
  }
  for (const ev of ["Tornado Watch", "Severe Thunderstorm Watch", "Winter Storm Watch", "Wind Advisory"]) {
    assert.deepStrictEqual(parseAlerts(asWarning(ev), NOW), [], `${ev} is ignored`);
  }
  // Cancelled, expired, not yet started, or a test message: ignored.
  const cancelled = asWarning("Tornado Warning");
  cancelled.features[2].properties.messageType = "Cancel";
  assert.deepStrictEqual(parseAlerts(cancelled, NOW), []);
  assert.deepStrictEqual(parseAlerts(asWarning("Tornado Warning"), Date.parse("2026-12-09T11:00:00-08:00")), []);
  assert.deepStrictEqual(parseAlerts(asWarning("Winter Storm Warning", 1), NOW), [], "#1 starts on the 10th");
  const test = asWarning("Tornado Warning");
  test.features[2].properties.status = "Test";
  assert.deepStrictEqual(parseAlerts(test, NOW), []);

  // Matching a house by its zone or county code, and the per-kind switches.
  const all = { tornado: true, thunderstorm: true, winterStorm: true };
  assert.deepStrictEqual(alertForHouse(a, ["WAZ048", "WAC007"], all),
    { kind: "winterStorm", key: "warn:winterStorm", ends: Date.parse("2026-12-09T10:00:00-08:00") });
  assert.strictEqual(alertForHouse(a, ["COZ040", "COC031"], all), null, "another place");
  assert.strictEqual(alertForHouse(a, ["WAZ048"], { ...all, winterStorm: false }), null, "switched off");
  assert.strictEqual(alertForHouse(a, [], all), null);
  // The strongest kind wins.
  const tor = parseAlerts(asWarning("Tornado Warning"), NOW)[0];
  assert.strictEqual(alertForHouse([...a, { ...tor, ugc: ["WAC007"] }], ["WAZ048", "WAC007"], all).kind, "tornado");
}

// ── Snow ─────────────────────────────────────────────────────────────────────
const snow = fx("nws_hourly_snow.json");
assert.ok(isSnowingNow(snow, NOW), "Light Snow, 86%");
assert.ok(isSnowingNow(snow, Date.parse("2026-12-08T22:10:00-08:00")), "Light Snow Likely, 55%");
assert.ok(!isSnowingNow(fx("nws_hourly_clear.json"), Date.parse("2026-12-08T20:30:00-07:00")), "Clear");
assert.ok(!isSnowingNow(snow, Date.parse("2026-12-10T12:00:00-08:00")), "no forecast for that hour: not snowing");
{
  const chance = clone(snow);
  chance.properties.periods[0].shortForecast = "Chance Light Snow";
  assert.ok(!isSnowingNow(chance, NOW));
  const low = clone(snow);
  low.properties.periods[0].probabilityOfPrecipitation.value = 30;
  assert.ok(!isSnowingNow(low, NOW));
  const rain = clone(snow);
  rain.properties.periods[0].shortForecast = "Light Rain";
  assert.ok(!isSnowingNow(rain, NOW));
  const mix = clone(snow);
  mix.properties.periods[0].shortForecast = "Rain And Snow";
  assert.ok(isSnowingNow(mix, NOW));
}

// ── Place ────────────────────────────────────────────────────────────────────
assert.deepStrictEqual(placeFromPoints(fx("nws_points.json")), {
  forecastHourly: "https://api.weather.gov/gridpoints/OTX/25,115/forecast/hourly",
  gridKey: "OTX_25_115",
  zones: ["WAZ048", "WAC007"],
});
{
  const bad = clone(fx("nws_points.json"));
  bad.properties.forecastHourly = "https://example.com/gridpoints/x";
  assert.strictEqual(placeFromPoints(bad), null, "only ever follow links to api.weather.gov");
  assert.strictEqual(placeFromPoints({}), null);
}
console.log("weather: all checks passed");
