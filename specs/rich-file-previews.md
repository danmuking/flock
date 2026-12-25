# Spec: Rich File Previews & Extended Syntax Highlighting

## 1. Goal
Upgrade Flock's built-in `CodeWorkspace` file viewer/editor to support rich previews for non-code assets and expanded language syntax highlighting:
1. **Rich Previews**:
   - **Markdown (`.md`, `.mdx`)**: Clean rendered GFM preview (headings, lists, task lists, tables, blockquotes, code blocks) with a `Code | Preview` toggle.
   - **Images & SVG (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.ico`, `.bmp`, `.avif`, `.svg`)**: Centered checkerboard preview canvas with zoom controls (`-`, `100%`, `+`, `Fit`) and dimensions/size metadata; `.svg` supports `Code | Preview` toggle.
   - **PDF (`.pdf`)**: Native browser PDF viewer via `Blob` URL inside the editor pane with download button and file size indicator.
   - **CSV / TSV (`.csv`, `.tsv`)**: Clean sticky-header table preview with row numbers and search filter, plus `Code | Table` toggle.
2. **Extended CodeMirror 6 Syntax Highlighting**:
   - Add YAML, SQL, Go, Java, C/C++, XML, PHP, plus Shell / TOML / Dockerfile legacy modes on top of existing JS/TS/Rust/JSON/CSS/HTML/Markdown/Python support.

## 2. Contract Changes
- **Backend (`crates/flock-daemon/src/files.rs`)**:
  - Extend `FileContentResponse` with backward-compatible fields:
    - `kind: String` (`"text"` | `"image"` | `"pdf"`)
    - `mime_type: Option<String>`
    - `encoding: String` (`"utf8"` | `"base64"`)
  - Allow reading image and PDF files up to `10 MB` as base64 (`encoding: "base64"`). Keep `.svg` as UTF-8 text (`kind: "text"`, `mime_type: Some("image/svg+xml")`) so both editing and live SVG preview work.
- **Frontend (`apps/desktop`)**:
  - Update `FileContentResponse` TypeScript interface in `src/renderer/src/types/protocol.ts`.
  - Add `FilePreview.tsx` rendering Markdown, Image/SVG, PDF, and CSV/TSV previews in Geist Monochrome Light + Stealth Dark.
  - Wire `Code | Preview` toggle, extended language packs, and file-type icons in `CodeWorkspace.tsx`.

## 3. Acceptance Criteria
- `read_workspace_file` unit tests cover UTF-8 text, PNG image (base64 + `image/png`), and PDF (base64 + `application/pdf`), while still rejecting unknown binary files and path traversal.
- `CodeWorkspace` renders Markdown, Image/SVG, PDF, and CSV/TSV previews cleanly in both Light and Dark themes.
- `cargo clippy --all-targets -- -D warnings`, `cargo test`, and `pnpm --filter @flock/desktop typecheck && build && build:web` all pass.
