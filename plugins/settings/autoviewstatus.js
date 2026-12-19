'use strict';

const DEFAULT_MODE = 'all';
const digits = (v) => String(v || '').split('@')[0].split(':')[0].replace(/\D/g, '');
function get(ctx, key, fallback) { try { return ctx.db && ctx.db.getValue ? ctx.db.getValue(key, fallback) : fallback; } catch { return fallback; } }
function set(ctx, key, value) { try { if (ctx.db && ctx.db.setValue) { ctx.db.setValue(key, value); return true; } } catch {} return false; }
function list(ctx) { const v = get(ctx, 'autoview_contacts', []); return Array.isArray(v) ? v : String(v || '').split(',').filter(Boolean); }
function validNumber(v) { const d = digits(v); return /^[1-9][0-9]{6,14}$/.test(d) ? d : ''; }

module.exports = {
  name: 'autoviewstatus', category: 'settings', commands: ['autoview', 'addview', 'delview', 'listview'], ownerOnly: true,
  description: 'Owner-only auto-view controls: all contacts or a private selected-contact list.',
  execute: async (ctx) => {
    const cmd = ctx.command || 'autoview';
    const args = ctx.args || [];
    const mode = String(get(ctx, 'autoview_mode', DEFAULT_MODE) || DEFAULT_MODE);
    if (cmd === 'addview' || cmd === 'delview') {
      const number = validNumber(args[0]);
      if (!number) return ctx.reply(`Usage: .${cmd} 2547XXXXXXXX (include country code, digits only)`);
      const contacts = list(ctx).map(digits);
      if (cmd === 'addview') {
        if (contacts.includes(number)) return ctx.reply('That number is already in your private auto-view list.');
        contacts.push(number); set(ctx, 'autoview_contacts', contacts);
        return ctx.reply(`✅ Added +${number} to your private selected auto-view list. Use .autoview select to activate it.`);
      }
      const next = contacts.filter((n) => n !== number); set(ctx, 'autoview_contacts', next);
      return ctx.reply(next.length === contacts.length ? 'That number was not in your selected list.' : `✅ Removed +${number} from your private selected auto-view list.`);
    }
    if (cmd === 'listview') {
      const contacts = list(ctx);
      return ctx.reply('🔒 *Private auto-view contacts*\n' + (contacts.length ? contacts.map((n, i) => `${i + 1}. +${n}`).join('\n') : 'No contacts selected yet.') + '\n\nOnly the linked owner can view or change this list.');
    }
    const arg = String(args[0] || '').toLowerCase();
    if (arg === 'on' || arg === 'off') {
      ctx.db?.setToggle?.('autoviewstatus', arg === 'on');
      return ctx.reply(arg === 'on' ? '✅ Auto-view enabled.' : '⛔ Auto-view disabled.');
    }
    if (['all', 'select'].includes(arg)) {
      set(ctx, 'autoview_mode', arg);
      ctx.db?.setToggle?.('autoviewstatus', true);
      if (arg === 'select' && !list(ctx).length) return ctx.reply('Selected mode is enabled, but your private list is empty. Add contacts with .addview 2547XXXXXXXX.');
      return ctx.reply(arg === 'all' ? '✅ Auto-view mode: ALL contacts.' : '✅ Auto-view mode: SELECTED contacts only. Your list is private.');
    }
    const enabled = ctx.db?.getToggle?.('autoviewstatus', true) !== false;
    return ctx.reply(`👁️ *AUTO-VIEW STATUS*\nStatus: ${enabled ? 'ON' : 'OFF'}\nMode: ${mode.toUpperCase()}\nSelected contacts: ${list(ctx).length}\n\n.autoview on|off\n.autoview all|select\n.addview 2547XXXXXXXX\n.delview 2547XXXXXXXX\n.listview`);
  },
  isAllowedSender(sender, db) {
    const mode = String(db?.getValue?.('autoview_mode', DEFAULT_MODE) || DEFAULT_MODE);
    if (mode !== 'select') return true;
    const allowed = db?.getValue?.('autoview_contacts', []) || [];
    const senderDigits = digits(sender);
    return Array.isArray(allowed) && allowed.some((n) => digits(n) === senderDigits);
  },
};
