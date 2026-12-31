/// Where a row lands: before the row `before` (nil: at the end), as a child of `parent` (nil: top level).
struct Landing: Equatable {
  var before: String?
  var parent: String?
  var depth: Int
}

/// A place among the rows of one of a container's collections.
struct Place: Equatable {
  var collection: String
  var landing: Landing
}

/// The rows of one collection, top to bottom, and how deep each one is nested.
struct Outline: Equatable {
  let ids: [String]
  let depths: [Int]

  /// Rows without a depth are on the top level.
  init(ids: [String], depths: [Int] = []) {
    self.ids = ids
    self.depths = ids.indices.map { depths.indices.contains($0) ? depths[$0] : 0 }
  }

  /// The row and its subtasks; empty without the row.
  func block(of id: String) -> [String] {
    guard let at = ids.firstIndex(of: id) else { return [] }
    return Array(ids[at..<end(of: at)])
  }

  /// The outline without the row and its subtasks.
  func without(_ id: String) -> Outline {
    guard let at = ids.firstIndex(of: id) else { return self }
    let block = at..<end(of: at)
    let rest = ids.indices.filter { !block.contains($0) }
    return Outline(ids: rest.map { ids[$0] }, depths: rest.map { depths[$0] })
  }

  /// The outline without rows that aren't in `ids`.
  func only(_ ids: [String]) -> Outline {
    let kept = Set(ids)
    let rest = self.ids.indices.filter { kept.contains(self.ids[$0]) }
    return Outline(ids: rest.map { self.ids[$0] }, depths: rest.map { depths[$0] })
  }

  /// Where the row is now.
  func place(of id: String) -> Landing? {
    guard let at = ids.firstIndex(of: id) else { return nil }
    return landing(at: end(of: at), under: parent(above: at, depth: depths[at]), depth: depths[at])
  }

  /// Where the row lands in `gap`, counted in the rows `without` it: gap 0 is above the first one.
  ///
  /// The rows around the gap limit the level: at most one below the row above, and no shallower than
  /// the row below, which would otherwise change its parent. Within that the row stays with its
  /// siblings, or else takes the shallowest level, moved by `steps` levels.
  func landing(of id: String, gap: Int, steps: Int) -> Landing {
    let rest = without(id)
    let deepest = gap > 0 ? rest.depths[gap - 1] + 1 : 0
    let shallowest = min(gap < rest.ids.count ? rest.depths[gap] : 0, deepest)
    var depth = shallowest
    if let now = place(of: id), (shallowest...deepest).contains(now.depth), rest.parent(above: gap, depth: now.depth) == now.parent {
      depth = now.depth
    }
    depth = min(max(depth + steps, shallowest), deepest)
    return rest.landing(at: gap, under: rest.parent(above: gap, depth: depth), depth: depth)
  }

  /// Past the neighbour with the same parent, above (-1) or below (1); nil without one.
  func step(_ id: String, by direction: Int) -> Landing? {
    guard let at = ids.firstIndex(of: id) else { return nil }
    let depth = depths[at]
    let own = parent(above: at, depth: depth)
    if direction < 0 {
      guard let above = depths[..<at].lastIndex(where: { $0 <= depth }), depths[above] == depth else { return nil }
      return landing(at: above, under: own, depth: depth)
    }
    let below = end(of: at)
    guard below < ids.count, depths[below] == depth else { return nil }
    return landing(at: end(of: below), under: own, depth: depth)
  }

  /// The index after the row's last subtask.
  private func end(of at: Int) -> Int {
    depths[(at + 1)...].firstIndex { $0 <= depths[at] } ?? ids.count
  }

  /// The row that a row at `at` belongs to if it is `depth` deep.
  private func parent(above at: Int, depth: Int) -> String? {
    guard depth > 0 else { return nil }
    return depths[..<at].lastIndex { $0 == depth - 1 }.map { ids[$0] }
  }

  private func landing(at index: Int, under parent: String?, depth: Int) -> Landing {
    Landing(before: index < ids.count ? ids[index] : nil, parent: parent, depth: depth)
  }
}
