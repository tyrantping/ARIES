'use strict';
/**
 * ARIES MD — .weather <city>
 * Open-Meteo geocoding + forecast APIs. No API key needed. Real data only —
 * if either API is unreachable the command says so instead of guessing.
 */

const WEATHER_CODES = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Depositing rime fog',
  51: 'Light drizzle', 53: 'Moderate drizzle', 55: 'Dense drizzle',
  56: 'Light freezing drizzle', 57: 'Dense freezing drizzle',
  61: 'Slight rain', 63: 'Moderate rain', 65: 'Heavy rain',
  66: 'Light freezing rain', 67: 'Heavy freezing rain',
  71: 'Slight snow', 73: 'Moderate snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Slight rain showers', 81: 'Moderate rain showers', 82: 'Violent rain showers',
  85: 'Slight snow showers', 86: 'Heavy snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with slight hail', 99: 'Thunderstorm with heavy hail',
};

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'ARIES-MD/1.0.0' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

module.exports = {
  name: 'weather',
  category: 'general',
  commands: ['weather'],
  aliases: {},
  description: 'Current weather for a city. Usage: .weather <city>',
  execute: async (ctx) => {
    try {
      const city = (ctx.text || '').trim();
      if (!city) {
        await ctx.reply('❌ Usage: .weather <city>\nExample: .weather Nairobi');
        return;
      }
      let geo;
      try {
        geo = await fetchJson(
          'https://geocoding-api.open-meteo.com/v1/search?name=' +
          encodeURIComponent(city) + '&count=1&language=en&format=json'
        );
      } catch (err) {
        await ctx.reply('❌ Could not reach the weather service. Please try again later.');
        return;
      }
      if (!geo || !geo.results || !geo.results.length) {
        await ctx.reply('❌ I could not find a place called "' + city + '". Check the spelling and try again.');
        return;
      }
      const place = geo.results[0];
      let fc;
      try {
        fc = await fetchJson(
          'https://api.open-meteo.com/v1/forecast?latitude=' + place.latitude +
          '&longitude=' + place.longitude +
          '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m' +
          '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1'
        );
      } catch (err) {
        await ctx.reply('❌ Found ' + place.name + ' but the forecast service is unreachable right now.');
        return;
      }
      const cur = fc.current || {};
      const daily = (fc.daily || {});
      const condition = WEATHER_CODES[cur.weather_code] || 'Unknown';
      const label = [place.name, place.admin1, place.country].filter(Boolean).join(', ');
      await ctx.reply(
        '🌤️ *Weather — ' + label + '*\n\n' +
        'Condition: ' + condition + '\n' +
        'Temperature: ' + (cur.temperature_2m !== undefined ? cur.temperature_2m + '°C' : '—') +
        (cur.apparent_temperature !== undefined ? ' (feels like ' + cur.apparent_temperature + '°C)' : '') + '\n' +
        'Humidity: ' + (cur.relative_humidity_2m !== undefined ? cur.relative_humidity_2m + '%' : '—') + '\n' +
        'Wind: ' + (cur.wind_speed_10m !== undefined ? cur.wind_speed_10m + ' km/h' : '—') +
        (cur.wind_direction_10m !== undefined ? ' from ' + cur.wind_direction_10m + '°' : '') + '\n' +
        'Today: high ' + (daily.temperature_2m_max ? daily.temperature_2m_max[0] + '°C' : '—') +
        ', low ' + (daily.temperature_2m_min ? daily.temperature_2m_min[0] + '°C' : '—') +
        (daily.precipitation_probability_max && daily.precipitation_probability_max[0] !== null
          ? ', rain chance ' + daily.precipitation_probability_max[0] + '%'
          : '') +
        '\n\nSource: Open-Meteo'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not get the weather. Please try again.'); } catch (_) {}
    }
  },
};
