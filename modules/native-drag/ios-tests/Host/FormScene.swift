import SwiftUI

/// Like Forgor's card details: a header and a `Form` in a sheet. The note is a text field while it is
/// edited and plain text otherwise. Only the note has `EndEditingOnTapOutside`. With `-long 1` it has
/// more lines.
struct FormScene: View {
  @State private var presented = false
  @State private var log = "-"

  var body: some View {
    VStack {
      StateLine(text: presented ? "open" : "closed", log: log)
      Button("Open") { presented = true }
    }
    .onAppear { presented = true }
    .sheet(isPresented: $presented, onDismiss: count) {
      FormSheet { log = "done"; presented = false }
    }
  }

  /// How many recognisers are left. After a swipe the sheet's views stay a moment longer.
  private func count() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
      let left = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        .flatMap { $0.gestureRecognizers ?? [] }.count { $0 is OutsideTap }
      log += ", \(left) left"
    }
  }
}

private struct FormSheet: View {
  let done: () -> Void
  @State private var title = "Title"
  @State private var note = "First line\nSecond line" + (UserDefaults.standard.bool(forKey: "long") ? "\nThree\nFour\nFive" : "")
  @State private var editing = false
  @State private var archived = 0
  @State private var dated = false
  @State private var column = "Todo"
  /// Every change of the note's focus, and of the title's.
  @State private var noteFocus = "-"
  @State private var titleFocus = "-"
  @State private var hides = 0
  @State private var asking = false
  @State private var phases = "-"
  @FocusState private var noteFocused: Bool
  @FocusState private var titleFocused: Bool

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Button("Cancel") { asking = true }
          .confirmationDialog("Discard changes?", isPresented: $asking) { Button("Discard Changes", role: .destructive) {} }
        Spacer()
        Text("Details").font(.headline)
        Spacer()
        Button("Done", action: done)
      }
      .buttonStyle(.borderless).padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 4)
      Text("note \(noteFocus), title \(titleFocus), hidden \(hides)").font(.caption2).accessibilityIdentifier("focus")
      Text("archived \(archived), dated \(dated), \(column)").font(.caption2).accessibilityIdentifier("values")
      Text(phases).font(.caption2).accessibilityIdentifier("phases")
      Form {
        Section {
          TextField("Title", text: $title).focused($titleFocused).accessibilityIdentifier("title")
          if editing {
            TextField("Note", text: $note, axis: .vertical).focused($noteFocused)
              .modifier(EndEditingOnTapOutside())
              .accessibilityIdentifier("note")
              .onAppear { noteFocused = true }
          } else {
            Button(note) { editing = true }.buttonStyle(.plain).accessibilityIdentifier("rendered")
          }
        }
        Section("Options") {
          Toggle("Dated", isOn: $dated)
          Button("Archive") { archived += 1 }
          Menu {
            Button("Doing") { column = "Doing" }
            Button("Done column") { column = "Done" }
          } label: {
            HStack { Text("Column"); Spacer(); Text(column) }.contentShape(.rect)
          }
        }
        Section { ForEach(1..<20) { Text("Line \($0)") } }
      }
      .onScrollPhaseChange { _, phase in phases += " \(phase)" }
    }
    .onChange(of: noteFocused) { _, focused in
      noteFocus = noteFocus == "-" ? "\(focused)" : noteFocus + " \(focused)"
      if !focused { editing = false }
    }
    .onChange(of: titleFocused) { _, focused in titleFocus = "\(focused)" }
    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in hides += 1 }
  }
}
