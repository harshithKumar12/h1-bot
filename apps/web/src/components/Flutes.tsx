/**
 * Layer A of the glass system: the two stacked fluted-glass overlays that sit
 * above the scene and below all content (design.md §4). They never wrap text.
 */
export function Flutes() {
  return (
    <>
      <div className="flutes-blur" aria-hidden="true" />
      <div className="flutes-light" aria-hidden="true" />
    </>
  )
}
