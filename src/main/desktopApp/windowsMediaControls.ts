import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import type { DesktopAppId } from "../playlistProviders";

export type MediaCommand = "status" | "play" | "pause" | "shuffle";

export interface MediaAppState {
  /** False when Windows knows of no such app that has played something. */
  found: boolean;
  /** The app's Windows ID, to address the same app again. */
  sourceId?: string;
  playing?: boolean;
  title?: string;
  artist?: string;
  /** Whether the app took the command. */
  accepted?: boolean;
}

export interface MediaControls {
  send(command: MediaCommand, target: MediaTarget): Promise<MediaAppState>;
  dispose(): void;
}

export interface MediaTarget {
  appId: DesktopAppId;
  /** Set to address exactly one app, whatever was used last. */
  sourceId?: string;
}

interface Reply extends MediaAppState {
  id: number;
  error?: string;
}

interface PendingReply {
  resolve(state: MediaAppState): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}

const REPLY_TIMEOUT_MS = 15_000;
/** PowerShell can take long to start on a busy PC. Giving up early would only start it over. */
const FIRST_REPLY_TIMEOUT_MS = 45_000;

/**
 * Reads one JSON command per line and answers each with one JSON line. It stays running between
 * pulls because PowerShell takes about a second to start.
 *
 * It is passed on the command line, so it must not contain double quotes.
 */
export const MEDIA_CONTROLS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
$reader = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), $utf8
$writer = New-Object System.IO.StreamWriter ([Console]::OpenStandardOutput()), $utf8
$writer.AutoFlush = $true
$manager = $null

function Initialize-Manager {
  if ($script:manager) { return }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
  } | Select-Object -First 1
  $type = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $script:manager = Wait-Operation ($type::RequestAsync()) $type
}

function Wait-Operation($operation, $type) {
  $task = $script:asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  if (-not $task.Wait(4000)) { throw 'Windows media controls did not answer.' }
  $task.Result
}

function Find-Session($request) {
  $sessions = @($script:manager.GetSessions() | Where-Object { $_.SourceAppUserModelId -notmatch $request.ignore })
  if ($request.sourceId) {
    return $sessions | Where-Object { $_.SourceAppUserModelId -eq $request.sourceId } | Select-Object -First 1
  }
  if ($request.match) {
    return $sessions | Where-Object { $_.SourceAppUserModelId -match $request.match } | Select-Object -First 1
  }
  $current = $script:manager.GetCurrentSession()
  if ($current -and $current.SourceAppUserModelId -notmatch $request.ignore) { return $current }
  $sessions | Select-Object -First 1
}

while ($null -ne ($line = $reader.ReadLine())) {
  $reply = @{ id = 0; found = $false }
  try {
    $request = $line | ConvertFrom-Json
    $reply.id = $request.id
    Initialize-Manager
    $session = Find-Session $request
    if ($session) {
      $reply.found = $true
      $reply.sourceId = $session.SourceAppUserModelId
      switch ($request.command) {
        'play' { $reply.accepted = Wait-Operation ($session.TryPlayAsync()) ([bool]) }
        'pause' { $reply.accepted = Wait-Operation ($session.TryPauseAsync()) ([bool]) }
        'shuffle' { $reply.accepted = Wait-Operation ($session.TryChangeShuffleActiveAsync($true)) ([bool]) }
        'status' {
          $reply.playing = $session.GetPlaybackInfo().PlaybackStatus.ToString() -eq 'Playing'
          try {
            $type = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
            $media = Wait-Operation ($session.TryGetMediaPropertiesAsync()) $type
            $reply.title = $media.Title
            $reply.artist = $media.Artist
          } catch { }
        }
      }
    }
  } catch {
    $reply.error = $_.Exception.Message
  }
  $writer.WriteLine(($reply | ConvertTo-Json -Compress))
}
`;

/** Which Windows app IDs belong to each app, from both its own installer and the Microsoft Store. */
const APP_ID_PATTERNS: Record<DesktopAppId, string> = {
  spotify: "spotify",
  "apple-music": "applemusic",
  "last-used": ""
};

export class WindowsMediaControls implements MediaControls {
  private helper: ChildProcessWithoutNullStreams | null = null;
  private hasAnswered = false;
  private nextId = 1;
  private readonly pending = new Map<number, PendingReply>();

  /** @param ownAppId This app's Windows ID, so its own player is never taken for a music app. */
  constructor(private readonly ownAppId: string) {}

  send(command: MediaCommand, target: MediaTarget): Promise<MediaAppState> {
    if (process.platform !== "win32") {
      return Promise.reject(new Error("Playing through a music app only works on Windows."));
    }

    return new Promise((resolve, reject) => {
      const helper = (this.helper ??= this.startHelper());
      const id = this.nextId++;
      const timeout = setTimeout(() => {
        // A stuck helper would hold up every later command, so start a new one next time.
        helper.kill();
        this.closeHelper(helper, "Windows media controls did not answer.");
      }, this.hasAnswered ? REPLY_TIMEOUT_MS : FIRST_REPLY_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timeout });
      helper.stdin.write(
        `${JSON.stringify({
          id,
          command,
          match: APP_ID_PATTERNS[target.appId],
          sourceId: target.sourceId ?? "",
          ignore: `^${this.ownAppId.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`
        })}\n`
      );
    });
  }

  /** Lets the helper finish what it was sent, then exit. */
  dispose(): void {
    this.helper?.stdin.end();
    this.helper = null;
  }

  private startHelper(): ChildProcessWithoutNullStreams {
    const powershell = path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe"
    );
    const helper = spawn(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", MEDIA_CONTROLS_SCRIPT], {
      windowsHide: true
    });
    let problem = "";
    this.hasAnswered = false;

    createInterface({ input: helper.stdout }).on("line", (line) => this.acceptReply(line));
    helper.stderr.on("data", (chunk: Buffer) => {
      problem = `${problem}${chunk.toString("utf8")}`.slice(0, 500);
    });
    // Writing to a helper that has just died fails here. The exit handler reports it.
    helper.stdin.on("error", () => undefined);
    helper.on("error", (error) => this.closeHelper(helper, error.message));
    helper.on("exit", () => this.closeHelper(helper, problem.trim() || "Windows media controls stopped."));
    return helper;
  }

  private acceptReply(line: string): void {
    let reply: Reply;
    try {
      reply = JSON.parse(line) as Reply;
    } catch {
      return;
    }

    this.hasAnswered = true;
    const pending = this.pending.get(reply.id);
    if (!pending) {
      return;
    }
    this.pending.delete(reply.id);
    clearTimeout(pending.timeout);
    const { id, error, ...state } = reply;
    if (error) {
      pending.reject(new Error(error));
    } else {
      pending.resolve(state);
    }
  }

  private closeHelper(helper: ChildProcessWithoutNullStreams, message: string): void {
    if (this.helper !== helper) {
      return;
    }
    this.helper = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error(message));
    }
    this.pending.clear();
  }
}
