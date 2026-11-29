import { api } from './api';
import { trackClientEvent, type ClientEventFields, type ClientEventName } from './clientEvents';

/** Reports a return-loop event for the signed-in person. Fire and forget; never throws. */
export function track(event: ClientEventName, fields: ClientEventFields = {}): void {
  trackClientEvent((path, body) => api.post(path, body), event, fields);
}
