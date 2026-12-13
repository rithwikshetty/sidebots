import SwiftUI

/// The window that saves, replaces or removes the OpenAI API key the person's
/// voice calls bill. Calls run on OpenAI's GPT-Live 1.1, which a ChatGPT plan
/// doesn't include, so they need an API key: this one, or else the one the
/// person's agents on Codex run on. The key goes to the server's `api-key`
/// command and stays on this Mac.
struct VoiceKeyView: View {
  let server: Server
  let done: () -> Void

  @State private var key = ""
  @State private var saving = false
  @State private var problem: String?

  private var saved: Bool { server.person?.voiceKey == true }
  private var typed: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    VStack(spacing: 20) {
      VStack(spacing: 8) {
        Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 72, height: 72)
        Text("Voice calls").font(.title2.bold())
        Text(words)
          .multilineTextAlignment(.center)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      VStack(alignment: .leading, spacing: 12) {
        Text(saved ? "Paste a new key to replace the one saved." : "Paste an OpenAI API key for calls.")
        SecureField(Provider.codex.keyStart, text: $key)
          .textFieldStyle(.roundedBorder)
          .accessibilityLabel("OpenAI API key for voice calls")
          .disabled(saving)
          .onSubmit(save)
        Text(.init("Make one in the \(Provider.codex.keyPage). Sidebots keeps it on this Mac and uses it only for calls, never for your agents' chats."))
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
        HStack {
          if saved {
            Button("Remove key", role: .destructive, action: remove)
              .disabled(saving)
              .help(server.account(.codex)?.signIn == "api-key" ? "Calls then use the API key your agents on Codex run on." : "Calls then need a key again.")
          }
          Spacer()
          if saving { ProgressView().controlSize(.small) }
          Button("Cancel", action: done).keyboardShortcut(.cancelAction)
          Button(saved ? "Replace" : "Save", action: save).keyboardShortcut(.defaultAction).disabled(saving || typed.isEmpty)
        }
      }
      if let problem {
        Text(problem).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .padding(28)
    .frame(width: 460)
  }

  /// What calls cost and where they go, then which key they bill now.
  private var words: String {
    let now =
      saved ? "They bill the key you saved here."
      : server.callsBillCodexKey ? "They bill the API key your agents on Codex run on."
      : "A ChatGPT plan doesn't include them, so they need an API key."
    return "Calls run on OpenAI's GPT-Live 1.1. OpenAI bills an API key for what each call uses, and what you say on a call goes to OpenAI. \(now)"
  }

  private func save() {
    guard !typed.isEmpty, !saving else { return }
    run(typed)
  }

  private func remove() {
    run(nil)
  }

  private func run(_ key: String?) {
    problem = nil
    saving = true
    Task {
      do {
        try await server.setVoiceKey(key)
        self.key = ""
        saving = false
        done()
      } catch {
        saving = false
        problem = error.localizedDescription
      }
    }
  }
}
