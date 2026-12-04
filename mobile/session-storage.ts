import type { PhoneSearchReceipt } from './phone-search-receipt';

export type Session = { server: string; token: string; phoneSearchReceipt?: PhoneSearchReceipt };

type Storage = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

const sessionKey = 'goodsHunter.session';

export function createSessionStorage(storage: Storage) {
  let pendingWrite: Promise<void> = Promise.resolve();

  function write(change: () => Promise<void>) {
    const operation = pendingWrite.then(change);
    pendingWrite = operation.catch(() => {});
    return operation;
  }

  async function read(): Promise<Session | null> {
    const saved = await storage.getItemAsync(sessionKey);
    return saved ? JSON.parse(saved) as Session | null : null;
  }

  return {
    read,
    save(session: Session | null) {
      return write(() => session
        ? storage.setItemAsync(sessionKey, JSON.stringify(session))
        : storage.deleteItemAsync(sessionKey));
    },
    savePhoneSearchReceipt(session: Session, receipt: PhoneSearchReceipt) {
      return write(async () => {
        const current = await read();
        if (current?.server === session.server && current.token === session.token) {
          await storage.setItemAsync(sessionKey, JSON.stringify({ ...current, phoneSearchReceipt: receipt }));
        }
      });
    },
  };
}
