'use strict';

const { ALMEER_REACTION, ALMEER_REACTION_ONE_LINE, ALMEER_REACTION_SMALL, MID_REACTIONS, MID_REACTION_NOTES, midReaction, parseMidSpec, resolveMidCount } = require('../../lib/statusHandler');
const DEFAULT_EMOJI = ALMEER_REACTION; // fresh-install default (1.0.10)
const BUILTIN = ['🖤', '🤍', '⚫', '⚪', '🔥', '✨', '💜', '🅰️'];
const digits = (v) => String(v || '').split('@')[0].split(':')[0].replace(/\D/g, '');
function get(ctx, key, fallback) { try { return ctx.db && ctx.db.getValue ? ctx.db.getValue(key, fallback) : fallback; } catch { return fallback; } }
function set(ctx, key, value) { try { if (ctx.db && ctx.db.setValue) { ctx.db.setValue(key, value); return true; } } catch {} return false; }
function list(ctx) { const v = get(ctx, 'autoreact_list', []); return Array.isArray(v) ? v : String(v || '').split(',').map(x => x.trim()).filter(Boolean); }
function contacts(ctx) { const v = get(ctx, 'autoreact_contacts', []); return Array.isArray(v) ? v : String(v || '').split(',').filter(Boolean); }
function validNumber(v) { const d = digits(v); return /^[1-9][0-9]{6,14}$/.test(d) ? d : ''; }

module.exports = {
  name: 'autoreactstatus', category: 'settings',
  commands: ['autoreact', 'setreact', 'addreact', 'delreact', 'listreact', 'reactmode', 'reactscope', 'addreactcontact', 'delreactcontact', 'listreactcontacts'],
  ownerOnly: true,
  description: 'Owner-only configurable status reactions: two-line ALMEER design, one-line ALMEER, mid1-mid6 spacers with adjustable count (mid1:5), default, normal, multiple/random, custom emojis.',
  execute: async (ctx) => {
    const cmd = ctx.command || 'autoreact'; const args = ctx.args || []; const arg = String(args[0] || '').trim();
    const mode = String(get(ctx, 'autoreact_mode', 'default') || 'default');
    let emojis = list(ctx); if (!emojis.length) emojis = [DEFAULT_EMOJI];
    if (cmd === 'autoreact') {
      if (['on', 'off'].includes(arg.toLowerCase())) {
        const turningOn = arg.toLowerCase() === 'on';
        const choice = String(args[1] || '').trim();
        // mid1 / mid1:5 — reject a bad spacer count BEFORE changing
        // anything, so a typo never silently changes the reaction.
        const midSpec = turningOn && choice ? parseMidSpec(choice) : null;
        if (midSpec && midSpec.error) return ctx.reply('❌ Nothing changed: ' + midSpec.error + '\nToo many blanks and WhatsApp wraps the name to the next line; too few and it stays too far left.');
        ctx.db?.setToggle?.('autoreactstatus', turningOn);
        if (turningOn && choice) {
          const key = choice.toLowerCase();
          if (key === 'almeer') { set(ctx, 'autoreact_mode', 'almeer'); return ctx.reply('✅ Auto-react enabled with your two-line design:\n' + ALMEER_REACTION + '\n\nIf WhatsApp clips the bottom line, switch with .autoreact on almeer1'); }
          if (key === 'almeer1') { set(ctx, 'autoreact_mode', 'almeer1'); return ctx.reply('✅ Auto-react enabled with the one-line design: ' + ALMEER_REACTION_ONE_LINE); }
          if (midSpec) {
            // Store keyword + count (the exact spacer string is built in
            // lib/statusHandler.js, so no copy-paste or trimming can eat
            // it) plus the owner's own written text, VERBATIM: everything
            // after the mode, joined with a single space where he typed
            // spaces, his characters never changed or decorated. No count
            // = the calibrated default. No text and no count clears the
            // name back to the small ALMEER design; changing only the
            // count (.autoreact on mid1:5) keeps his saved name, so tuning
            // the spacing never loses it.
            const mid = midSpec.mode;
            const typed = args.slice(2).map(String).join(' ');
            const ownerText = typed || (midSpec.count !== null ? String(get(ctx, 'autoreact_mid_text', '') || '') : '');
            set(ctx, 'autoreact_mode', mid);
            set(ctx, 'autoreact_mid_count', midSpec.count === null ? '' : midSpec.count);
            set(ctx, 'autoreact_mid_text', ownerText);
            const count = resolveMidCount(mid, midSpec.count);
            return ctx.reply(`✅ Auto-react enabled with spacer ${mid.toUpperCase()} x${count} (${MID_REACTION_NOTES[mid]})${ownerText ? ', your name exactly as you wrote it' : ''}:\n` + midReaction(mid, ownerText, midSpec.count) + `\n\nPost a fresh status from your other number and check the viewed-by list.\nIf WhatsApp wraps the name to the next line, the number is too big — lower it: .autoreact on ${mid}:${Math.max(0, count - 2)}\nIf the name is still too far left, raise it: .autoreact on ${mid}:${Math.min(30, count + 2)}\nWrite your own name: .autoreact on ${mid}:${count} ` + ALMEER_REACTION_SMALL);
          }
          if (key === 'random') { set(ctx, 'autoreact_mode', ''); set(ctx, 'autoreact_emoji', 'random'); return ctx.reply('✅ Auto-react enabled with a RANDOM emoji each time.'); }
          if (choice.includes(',')) {
            const parts = choice.split(',').map(x => x.trim()).filter(Boolean);
            if (!parts.length) return ctx.reply('❌ Give at least one emoji, e.g. .autoreact on ❤️,🔥,😂');
            set(ctx, 'autoreact_list', parts); set(ctx, 'autoreact_mode', 'multiple');
            return ctx.reply('✅ Auto-react enabled, picking randomly from: ' + parts.join(' '));
          }
          set(ctx, 'autoreact_default', choice); set(ctx, 'autoreact_mode', 'default');
          return ctx.reply('✅ Auto-react enabled with emoji: ' + choice);
        }
        return ctx.reply(turningOn ? '✅ Auto-react enabled.' : '⛔ Auto-react disabled.');
      }
      const on = ctx.db?.getToggle?.('autoreactstatus', false) === true;
      return ctx.reply(`💬 *AUTO-REACT STATUS*\nStatus: ${on ? 'ON' : 'OFF'}\nMode: ${mode.toUpperCase()}\nDefault: ${get(ctx, 'autoreact_default', DEFAULT_EMOJI)}\nEmojis: ${emojis.join(' ')}\nScope: ${get(ctx, 'autoreact_scope', 'all')}\n\n.autoreact on|off\n.autoreact on almeer (two-line ✧ALMEER✧ design)\n.autoreact on almeer1 (one line)\n.autoreact on mid1|mid2|mid3|mid4|mid5|mid6 (push ${ALMEER_REACTION_SMALL} right into the empty space, calibrated to stay on one line; mid5 ⬛ / mid6 ┈ always take width)\n.autoreact on mid1:5 (choose the spacer count yourself, 0-30, same for mid2-mid6 — if WhatsApp wraps the name to the next line the number is too big, lower it; too far left, raise it)\n.autoreact on mid1:5 ${ALMEER_REACTION_SMALL} (or write ANY name there yourself — the unseen spacers go in front automatically and your name is never changed)\n.autoreact on 🔥 | random | ❤️,🔥,😂\n.reactmode default|normal|multiple|almeer|almeer1|mid1-mid6|custom\n.setreact 🖤\n.addreact 🔥\n.delreact 🔥\n.listreact\n.reactscope all|select`);
    }
    if (cmd === 'setreact') {
      if (!arg) return ctx.reply('Usage: .setreact 🖤');
      set(ctx, 'autoreact_default', arg); set(ctx, 'autoreact_mode', 'default');
      return ctx.reply(`✅ Default status reaction set to ${arg}.`);
    }
    if (cmd === 'addreact' || cmd === 'delreact') {
      if (!arg) return ctx.reply(`Usage: .${cmd} 🔥`);
      const current = list(ctx);
      if (cmd === 'addreact') { if (!current.includes(arg)) current.push(arg); set(ctx, 'autoreact_list', current); return ctx.reply(`✅ Added ${arg}. Current emojis: ${current.join(' ')}`); }
      const next = current.filter(e => e !== arg); set(ctx, 'autoreact_list', next); return ctx.reply(next.length === current.length ? 'That emoji was not in the list.' : `✅ Removed ${arg}.`);
    }
    if (cmd === 'listreact') return ctx.reply(`🖤 *Configured reactions*\nDefault: ${get(ctx, 'autoreact_default', DEFAULT_EMOJI)}\nList: ${emojis.join(' ')}`);
    if (cmd === 'reactmode') {
      const midSpec = parseMidSpec(arg);
      if (midSpec && midSpec.error) return ctx.reply('❌ Nothing changed: ' + midSpec.error);
      const allowed = ['default', 'normal', 'multiple', 'almeer', 'almeer1', ...Object.keys(MID_REACTIONS), 'custom'];
      const wanted = midSpec ? midSpec.mode : arg.toLowerCase();
      if (!allowed.includes(wanted)) return ctx.reply('Usage: .reactmode default|normal|multiple|almeer|almeer1|mid1|mid2|mid3|mid4|mid5|mid6|custom (mid modes also take a count, e.g. .reactmode mid1:5)');
      set(ctx, 'autoreact_mode', wanted);
      if (midSpec) set(ctx, 'autoreact_mid_count', midSpec.count === null ? '' : midSpec.count);
      const note = wanted === 'almeer' ? '\n' + ALMEER_REACTION + '\nLive-tested: two real lines, growing upward from the avatar. One line: .autoreact on almeer1'
        : wanted === 'almeer1' ? ' ' + ALMEER_REACTION_ONE_LINE
        : midSpec ? ` x${resolveMidCount(midSpec.mode, midSpec.count)} (${MID_REACTION_NOTES[midSpec.mode]})\n` + midReaction(midSpec.mode, get(ctx, 'autoreact_mid_text', ''), midSpec.count) + '\nIf WhatsApp wraps the name to the next line, lower the number; too far left, raise it.' : '';
      return ctx.reply(`✅ Reaction mode set to ${wanted.toUpperCase()}.${note}`);
    }
    if (cmd === 'reactscope') {
      if (!['all', 'select'].includes(arg.toLowerCase())) return ctx.reply('Usage: .reactscope all|select');
      set(ctx, 'autoreact_scope', arg.toLowerCase()); return ctx.reply(`✅ Auto-react scope: ${arg.toUpperCase()}.`);
    }
    if (cmd === 'addreactcontact' || cmd === 'delreactcontact') {
      const number = validNumber(arg); if (!number) return ctx.reply(`Usage: .${cmd} 2547XXXXXXXX`);
      const current = contacts(ctx).map(digits);
      if (cmd === 'addreactcontact') { if (!current.includes(number)) current.push(number); set(ctx, 'autoreact_contacts', current); return ctx.reply(`✅ Added +${number} to selected auto-react contacts.`); }
      const next = current.filter(n => n !== number); set(ctx, 'autoreact_contacts', next); return ctx.reply(`✅ Removed +${number} from selected auto-react contacts.`);
    }
    if (cmd === 'listreactcontacts') return ctx.reply('🔒 *Selected auto-react contacts*\n' + (contacts(ctx).length ? contacts(ctx).map((n,i)=>`${i+1}. +${n}`).join('\n') : 'No contacts selected.'));
  },
  isAllowedSender(sender, db) {
    if (String(db?.getValue?.('autoreact_scope', 'all') || 'all') !== 'select') return true;
    const allowed = db?.getValue?.('autoreact_contacts', []) || [];
    const d = digits(sender); return Array.isArray(allowed) && allowed.some(n => digits(n) === d);
  },
  DEFAULT_EMOJI, BUILTIN, ALMEER_REACTION, ALMEER_REACTION_ONE_LINE, ALMEER_REACTION_SMALL, MID_REACTIONS,
};
