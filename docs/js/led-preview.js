/* AFTERGLO LED strip preview for the browser.
 *
 * A line-for-line port of computePreviewFrame() in the app
 * (app/lib/widgets/led_preview.dart), which itself mirrors the firmware's
 * agcore renderFrame(). Same inputs give the same colours as the app.
 * Keep the two in step when an effect changes.
 *
 * Differences from Dart handled here:
 *   - Dart's % on a positive divisor is never negative; JS's can be -> mod().
 *   - Dart ~/ truncates; JS uses Math.trunc.
 *   - hash32 uses 32-bit unsigned maths via Math.imul and >>> 0.
 *
 * Exposes window.AGLed = { EFFECTS, computeFrame, drawStrip, describe }.
 */
(function () {
  'use strict';

  var E = {
    solid: 0, chase: 1, twinkle: 2, meteor: 3, breathe: 4, theater: 5, wipe: 6,
    rainbow: 7, sparkle: 8, fire: 9, snake: 10, waterfall: 11, bounce: 12,
    heartbeat: 13, shimmer: 14, strobe: 15, pendulum: 16, colorSwap: 17,
    snow: 18, fade: 19, comets: 20,
  };
  var NAMES = ['Solid', 'Chase', 'Twinkle', 'Meteor', 'Breathe', 'Theater', 'Wipe',
    'Rainbow', 'Sparkle', 'Fire', 'Snake', 'Waterfall', 'Bounce', 'Heartbeat',
    'Shimmer', 'Strobe', 'Pendulum', 'Color Swap', 'Snow', 'Fade', 'Comets'];

  var BLACK = [0, 0, 0], WHITE = [255, 255, 255];

  function mod(a, n) { var r = a % n; return r < 0 ? r + n : r; }
  function idiv(a, b) { return Math.trunc(a / b); }
  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }

  function fromHex(h) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(h || '').trim());
    if (!m) return [255, 255, 255];
    var v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  function scale(c, s) {
    return [clamp(Math.round(c[0] * s), 0, 255), clamp(Math.round(c[1] * s), 0, 255), clamp(Math.round(c[2] * s), 0, 255)];
  }
  function blend(a, b, t) {
    var tt = clamp(t, 0, 1);
    return [
      clamp(Math.round(a[0] + (b[0] - a[0]) * tt), 0, 255),
      clamp(Math.round(a[1] + (b[1] - a[1]) * tt), 0, 255),
      clamp(Math.round(a[2] + (b[2] - a[2]) * tt), 0, 255),
    ];
  }
  function cubicFalloff(t) { var tt = clamp(t, 0, 1), inv = 1 - tt; return inv * inv * inv; }
  function hash32(x) {
    x = x >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b) >>> 0;
    x ^= x >>> 16;
    return x >>> 0;
  }
  // Flutter HSVColor.toColor()
  function hsv(h, s, v) {
    var chroma = s * v;
    var hp = h / 60;
    var secondary = chroma * (1 - Math.abs(mod(hp, 2) - 1));
    var match = v - chroma;
    var r, g, b;
    if (hp < 1) { r = chroma; g = secondary; b = 0; }
    else if (hp < 2) { r = secondary; g = chroma; b = 0; }
    else if (hp < 3) { r = 0; g = chroma; b = secondary; }
    else if (hp < 4) { r = 0; g = secondary; b = chroma; }
    else if (hp < 5) { r = secondary; g = 0; b = chroma; }
    else { r = chroma; g = 0; b = secondary; }
    return [Math.round((r + match) * 255), Math.round((g + match) * 255), Math.round((b + match) * 255)];
  }

  /** LightPattern.bandSequence: colors repeated by colorCounts (cap 512). */
  function bandSequence(p) {
    var colors = p.colors || [], counts = p.colorCounts || [];
    if (!counts.length || !colors.length) return [];
    var out = [];
    for (var i = 0; i < colors.length; i++) {
      var n = i < counts.length ? counts[i] : 1;
      for (var k = 0; k < n && out.length < 512; k++) out.push(colors[i]);
    }
    return out;
  }

  /**
   * One frame: an array of [r,g,b] per LED.
   * p = preset JSON {effect, colors, colorCounts?, perLed?, speed, density}.
   */
  function computeFrame(p, count, nowMs, o) {
    o = o || {};
    var brightness = o.brightness == null ? 100 : o.brightness;
    var speedMultiplier = o.speedMultiplier == null ? 1 : o.speedMultiplier;
    var reverse = !!o.reverse;
    if (o.power === false) { var off = []; for (var z = 0; z < count; z++) off.push(BLACK); return off; }

    var palette = (p.colors || []).map(fromHex);
    var perLedSrc = (p.perLed && p.perLed.length) ? p.perLed : bandSequence(p);
    var perLed = perLedSrc.map(fromHex);
    var density = p.density == null ? 4 : Number(p.density) || 0;
    var block = density > 0 ? density : 1;
    var patternLen = perLed.length ? perLed.length : (palette.length === 0 ? 1 : palette.length * block);
    var speed = p.speed == null ? 1 : Number(p.speed);
    var t = Math.round(nowMs * speed * speedMultiplier);
    var tf = nowMs * speed * speedMultiplier;
    var bri = brightness / 100;
    var effect = Number(p.effect) || 0;

    function paletteColor(i, blockSize) {
      if (perLed.length) return perLed[mod(i, perLed.length)];
      if (!palette.length) return WHITE;
      var b = blockSize > 0 ? idiv(i, blockSize) : i;
      if (b < 0) b += palette.length * 1000;
      return palette[mod(b, palette.length)];
    }

    var out = new Array(count);
    for (var idx = 0; idx < count; idx++) {
      var i = reverse ? count - 1 - idx : idx;
      var c = BLACK, level, phase, cycle, pos, d, span, headF, x, e, tt, n, ph;
      switch (effect) {
        case E.solid:
          c = paletteColor(i, block); break;
        case E.chase: {
          var shiftF = mod(tf / 120, patternLen);
          var vp = i + shiftF;
          var i1 = Math.floor(vp);
          c = blend(paletteColor(i1, block), paletteColor(i1 + 1, block), vp - i1);
          break;
        }
        case E.twinkle:
          phase = hash32(i * 7919);
          cycle = 1500 + (phase % 1700);
          pos = mod(t + phase, cycle * 4);
          level = pos < cycle ? pos / cycle : pos < cycle * 2 ? 1 - (pos - cycle) / cycle : 0.12;
          c = scale(paletteColor(phase >>> 8, 1), level);
          break;
        case E.meteor: {
          var trailLen = 16;
          span = count + trailLen + 4;
          headF = mod(tf / 40, span);
          var sweep = Math.floor(tf / 40 / span);
          d = headF - i;
          if (d >= 0 && d < trailLen) c = scale(paletteColor(sweep, 1), cubicFalloff(d / trailLen));
          break;
        }
        case E.breathe:
          ph = mod(t, 4000) / 4000 * 2 * Math.PI;
          level = (90 + 82.5 * (1 - Math.cos(ph))) / 255;
          c = scale(paletteColor(i, block), level);
          break;
        case E.theater: {
          var shift = mod(idiv(t, 160), 3);
          if (mod(i + shift, 3) === 0) c = paletteColor(idiv(i, 3), 1);
          break;
        }
        case E.wipe: {
          var posF = tf / 60;
          var totalSteps = Math.floor(posF / count);
          var edge = mod(posF, count);
          var nColors = palette.length;
          var cur = nColors === 0 ? WHITE : palette[mod(totalSteps, nColors)];
          var prev = nColors === 0 ? BLACK : palette[mod(totalSteps + nColors - 1, nColors)];
          var edgeFrac = edge - Math.floor(edge);
          c = i < edge ? cur : i < edge + 1 ? blend(prev, cur, edgeFrac) : prev;
          break;
        }
        case E.rainbow: {
          var hue = mod((i * 360 / count) + t / 30 * 360 / 256, 360);
          c = hsv(hue, 0.94, 1);
          break;
        }
        case E.sparkle: {
          var base = scale(paletteColor(i, block), 90 / 255);
          var slotLen = 480, glint = 300;
          tt = t + (hash32(i * 7919 + 17) % slotLen);
          pos = mod(tt, slotLen);
          c = base;
          if ((hash32(i * 31 + idiv(tt, slotLen) * 7919) & 7) === 0 && pos < glint) {
            x = pos / glint;
            e = x < 0.35 ? x / 0.35 : (1 - x) / 0.65;
            e = e * e * (3 - 2 * e);
            c = blend(base, WHITE, e);
          }
          break;
        }
        case E.colorSwap: {
          if (!palette.length) { c = WHITE; break; }
          phase = hash32(i * 7919 + 5);
          cycle = 2200 + (phase % 2800);
          var fade = 900;
          tt = t + phase;
          n = idiv(tt, cycle); pos = mod(tt, cycle);
          var pick = function (k) { return palette[hash32(i * 31 + k * 7919) % palette.length]; };
          c = pick(n);
          if (pos >= cycle - fade) {
            x = (pos - (cycle - fade)) / fade;
            c = blend(c, pick(n + 1), x * x * (3 - 2 * x));
          }
          break;
        }
        case E.snow: {
          phase = hash32(i * 2741 + 11);
          cycle = 3500 + (phase % 3500);
          tt = t + phase;
          x = mod(tt, cycle) / cycle;
          e = x < 0.2 ? x / 0.2 : x < 0.42 ? 1 : x < 0.62 ? (0.62 - x) / 0.2 : 0;
          e = e * e * (3 - 2 * e);
          var h = hash32(i * 131 + idiv(tt, cycle) * 7919);
          var peak = 0.55 + (h % 46) / 100;
          var col = !palette.length ? WHITE : palette[(h >>> 8) % palette.length];
          c = scale(col, e * peak);
          break;
        }
        case E.fire: {
          n = hash32(i * 131 + idiv(t, 70));
          var heat = (120 + (n % 136)) / 255;
          c = scale(paletteColor(i, block), heat);
          break;
        }
        case E.snake: {
          var len = 6 + block * 3;
          span = count + len;
          headF = mod(tf / 50, span);
          d = headF - i;
          if (d >= 0 && d < len) {
            var body = paletteColor(Math.floor(d), block);
            c = d < 1 ? blend(WHITE, body, d) : scale(body, cubicFalloff((d - 1) / (len - 1)));
          }
          break;
        }
        case E.waterfall: {
          var mid = count / 2;
          var tl = 24;
          span = mid + tl + 4;
          var pf = mod(tf / 40, span);
          var cyc = Math.floor(tf / 40 / span);
          var dist = Math.abs(i - mid);
          d = pf - dist;
          if (d >= 0 && d < tl) c = scale(paletteColor(cyc, 1), cubicFalloff(d / tl));
          else if (d >= tl) c = scale(paletteColor(cyc, 1), 70 / 255);
          break;
        }
        case E.bounce: {
          span = count > 1 ? count - 1 : 1;
          tt = tf / 30;
          var leg = Math.floor(tt / span);
          var posIn = mod(tt, span);
          var forward = mod(leg, 2) === 0;
          headF = forward ? posIn : span - posIn;
          d = forward ? headF - i : i - headF;
          if (d >= 0 && d < 12) c = scale(paletteColor(leg, 1), cubicFalloff(d / 12));
          break;
        }
        case E.heartbeat: {
          ph = mod(t, 1400);
          level = 25;
          if (ph < 200) level = 255 - ph;
          if (ph >= 300 && ph < 500) level = 230 - (ph - 300);
          if (level < 25) level = 25;
          c = scale(paletteColor(i, block), level / 255);
          break;
        }
        case E.shimmer:
          n = hash32(i * 977 + idiv(t, 60));
          c = scale(paletteColor(i, block), (130 + (n % 126)) / 255);
          break;
        case E.pendulum: {
          ph = mod(tf, 4000) / 4000;
          var sw = (1 - Math.cos(ph * 2 * Math.PI)) / 2;
          var vp2 = i + sw * patternLen;
          var j1 = Math.floor(vp2);
          c = blend(paletteColor(j1, block), paletteColor(j1 + 1, block), vp2 - j1);
          break;
        }
        case E.comets: {
          var gap = block < 6 ? 6 : block;
          var legLen = gap * 4;
          var periodMs = legLen * 2 * 40 * 1.4;
          ph = mod(tf, periodMs) / periodMs;
          var off2 = (1 - Math.cos(ph * 2 * Math.PI)) / 2 * legLen;
          var vel = Math.sin(ph * 2 * Math.PI);
          var tail = 1 + gap * 0.4 * Math.abs(vel);
          var rel = vel >= 0 ? off2 - i : i - off2;
          d = mod(rel, gap);
          if (d < tail) {
            var head = vel >= 0 ? i + d : i - d;
            var k = Math.floor((head - off2) / gap + 0.5);
            var cc = !palette.length ? WHITE : palette[mod(k, palette.length)];
            c = scale(cc, cubicFalloff(d / tail));
          }
          break;
        }
        case E.fade: {
          if (!palette.length) { c = WHITE; break; }
          var hold = 3000, fd = 1500, step = hold + fd;
          n = idiv(t, step); pos = mod(t, step);
          c = palette[mod(n, palette.length)];
          if (pos >= hold) {
            x = (pos - hold) / fd;
            c = blend(c, palette[mod(n + 1, palette.length)], x * x * (3 - 2 * x));
          }
          break;
        }
        case E.strobe: {
          ph = mod(t, 500);
          if (ph < 270) {
            e = ph < 70 ? ph / 70 : (270 - ph) / 200;
            e = e * e * (3 - 2 * e);
            c = scale(paletteColor(idiv(t, 500), block), e);
          }
          break;
        }
        default:
          c = paletteColor(i, block);
      }
      out[idx] = scale(c, bri);
    }
    return out;
  }

  /** Paint one frame of glowing dots onto a canvas (CSS-pixel sized). */
  function drawStrip(ctx, colors, w, h) {
    ctx.clearRect(0, 0, w, h);
    var n = colors.length;
    if (!n) return;
    var gap = w / n;
    var y = h / 2;
    var r = Math.max(1.5, Math.min(gap * 0.36, h * 0.22));
    for (var i = 0; i < n; i++) {
      var c = colors[i];
      var x = gap * (i + 0.5);
      var lum = (c[0] + c[1] + c[2]) / 765;
      if (lum > 0.02) {
        var g = ctx.createRadialGradient(x, y, 0, x, y, r * 3.2);
        g.addColorStop(0, 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (0.55 * lum).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',0)');
        ctx.fillStyle = g;
        ctx.fillRect(x - r * 3.2, y - r * 3.2, r * 6.4, r * 6.4);
        ctx.fillStyle = 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
      } else {
        ctx.fillStyle = '#1C1B18';
      }
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  var COLOR_NAMES = [
    ['red', [255, 0, 0]], ['orange', [255, 140, 0]], ['yellow', [255, 230, 0]], ['gold', [212, 164, 58]],
    ['green', [0, 200, 0]], ['teal', [0, 160, 160]], ['blue', [0, 70, 255]], ['sky blue', [0, 190, 255]],
    ['purple', [128, 0, 200]], ['pink', [255, 80, 170]], ['white', [255, 255, 255]], ['warm white', [255, 200, 120]],
  ];
  function colorName(hex) {
    var c = fromHex(hex), best = '', bd = 1e9;
    for (var i = 0; i < COLOR_NAMES.length; i++) {
      var k = COLOR_NAMES[i][1];
      var dd = (c[0] - k[0]) * (c[0] - k[0]) + (c[1] - k[1]) * (c[1] - k[1]) + (c[2] - k[2]) * (c[2] - k[2]);
      if (dd < bd) { bd = dd; best = COLOR_NAMES[i][0]; }
    }
    return best;
  }

  /** Short text for screen readers: "Chase in red, white and green." */
  function describe(p) {
    if (!p) return '';
    var name = NAMES[Number(p.effect)] || 'Light';
    var seen = [];
    (p.colors || []).forEach(function (h) { var n = colorName(h); if (seen.indexOf(n) < 0) seen.push(n); });
    if (Number(p.effect) === E.rainbow) return name + ' in every color.';
    if (!seen.length) return name + '.';
    var list = seen.length === 1 ? seen[0] : seen.slice(0, -1).join(', ') + ' and ' + seen[seen.length - 1];
    return name + ' in ' + list + '.';
  }

  window.AGLed = { EFFECTS: E, NAMES: NAMES, computeFrame: computeFrame, drawStrip: drawStrip, describe: describe };
})();
