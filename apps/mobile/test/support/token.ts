/** A JWT-shaped access token (unsigned: the app only reads `sub` from it, to key offline data per user). */
export function fakeAccessToken(sub = "test-user"): string {
  const part = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${part({ alg: "none" })}.${part({ sub })}.sig`;
}
