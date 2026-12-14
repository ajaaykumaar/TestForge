/**
 * Admin inbox: things an admin should act on (new device profiles, newly discovered emulators /
 * simulators / cloud devices, devices added by another admin). Shown in the header bell for admins and
 * forwarded to Google Chat / Teams channels subscribed to the "device" event.
 */
import { randomBytes } from 'node:crypto';
import { hub } from '../lib/hub';
import { JsonStore } from '../lib/json-store';
import { notifyAdminsInChat } from './chat';

export interface AdminNotice {
  id: string; at: string; kind: 'device' | 'system'; title: string; body: string; link?: string; readBy: string[];
}
const store = new JsonStore<{ notices: AdminNotice[] }>('notifications.json', () => ({ notices: [] }));

export const notifications = {
  list(user: string, limit = 50) {
    return store.get().notices.slice(-limit).reverse().map((n) => ({ ...n, read: n.readBy.includes(user), readBy: undefined }));
  },
  unread: (user: string) => store.get().notices.filter((n) => !n.readBy.includes(user)).length,
  markRead(user: string, ids?: string[]) {
    store.update((d) => { for (const n of d.notices) if ((!ids || ids.includes(n.id)) && !n.readBy.includes(user)) n.readBy.push(user); });
    return { unread: notifications.unread(user) };
  },
  async push(input: { kind: AdminNotice['kind']; title: string; body: string; link?: string }) {
    const n: AdminNotice = { id: 'ntf_' + randomBytes(4).toString('hex'), at: new Date().toISOString(), readBy: [], ...input };
    store.update((d) => { d.notices.push(n); d.notices = d.notices.slice(-500); });
    hub.global({ type: 'notification:new', id: n.id, kind: n.kind });
    console.log(`[admin] ${n.title}`);
    await notifyAdminsInChat({ title: n.title, body: n.body, link: n.link }).catch(() => []);
    return n;
  },
};
