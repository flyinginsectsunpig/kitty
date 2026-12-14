import { config } from "../config";

/** The same link web's QR code holds: a browser opens the web page (guests welcome), the app opens the bill. */
export const tableLink = (sessionId: string, groupId: string) => `${config.webUrl}/t/${sessionId}?g=${groupId}`;
