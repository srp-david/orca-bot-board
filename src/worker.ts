// The plugin's worker. Orca calls activate(orca) once when the worker starts.
// It only wires modules together (docs/design.md 4.1); nothing is wired yet.
import type { OrcaWorkerApi } from 'orca/worker'

export default function activate(_orca: OrcaWorkerApi): void {}
