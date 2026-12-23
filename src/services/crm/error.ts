export class CRMError extends Error {
  constructor(public readonly clientMessage: string, public readonly status: number, detail?: string) {
    super(detail ? `${clientMessage}: ${detail}` : clientMessage);
  }

  static async fromResponse(provider: string, operation: string, response: Response) {
    let detail: string | undefined;
    try {
      detail = (typeof response.text === "function"
        ? await response.text()
        : JSON.stringify(await response.json()))?.slice(0, 300);
    } catch {
      // The HTTP status is still available when the provider body is unreadable.
    }
    return new CRMError(`${provider}: ${operation} failed (${response.status})`, 502, detail);
  }
}
