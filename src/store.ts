export class StoreError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface Loaded<T> {
  data: T;
  sha: string | null;
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromBase64(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

export class GitHubStore {
  private repo: string;
  private token: string;

  constructor(repo: string, token: string) {
    this.repo = repo;
    this.token = token;
  }

  private noAccess(): StoreError {
    return new StoreError(
      `This token can't see ${this.repo}. On GitHub, edit the token: Resource owner must be your own account, Repository access → Only select repositories → ${this.repo.split("/")[1]}, and Permissions → Contents → Read and write. Then paste it again.`,
      404,
    );
  }

  async checkAccess(): Promise<void> {
    const res = await this.call("", {}, true);
    if (res.status === 404) throw this.noAccess();
    if (!res.ok) throw new StoreError(`GitHub returned ${res.status} checking access to ${this.repo}.`, res.status);
  }

  private async call(path: string, init: RequestInit = {}, repoRoot = false): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(repoRoot ? `https://api.github.com/repos/${this.repo}` : `https://api.github.com/repos/${this.repo}/contents/${path}`, {
        ...init,
        cache: "no-store",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
      });
    } catch {
      throw new StoreError("Can't reach GitHub. Check the connection.", 0);
    }
    if (res.status === 401) throw new StoreError("GitHub refused the token. It may have expired: sign out and paste a new one.", 401);
    if (res.status === 403) {
      throw new StoreError(`The token isn't allowed to change ${this.repo}. On GitHub, edit the token and set Permissions → Contents → Read and write.`, 403);
    }
    return res;
  }

  async read<T>(path: string, fallback: T): Promise<Loaded<T>> {
    const res = await this.call(`${path}?ref=main`);
    if (res.status === 404) {
      await this.checkAccess();
      return { data: fallback, sha: null };
    }
    if (!res.ok) throw new StoreError(`GitHub returned ${res.status} reading ${path}.`, res.status);
    const body = (await res.json()) as { content: string; sha: string };
    return { data: JSON.parse(fromBase64(body.content)) as T, sha: body.sha };
  }

  async write<T>(path: string, data: T, sha: string | null, message: string): Promise<string> {
    const res = await this.call(path, {
      method: "PUT",
      body: JSON.stringify({
        message,
        content: toBase64(`${JSON.stringify(data, null, 2)}\n`),
        branch: "main",
        ...(sha ? { sha } : {}),
      }),
    });
    if (res.status === 404) throw this.noAccess();
    if (res.status === 409 || res.status === 422) {
      throw new StoreError("The data changed somewhere else since this page loaded. Reload and try again.", 409);
    }
    if (!res.ok) throw new StoreError(`GitHub returned ${res.status} saving ${path}.`, res.status);
    const body = (await res.json()) as { content: { sha: string } };
    return body.content.sha;
  }
}
