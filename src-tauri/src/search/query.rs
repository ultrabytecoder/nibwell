//! Query construction, snippet generation, and search execution.
//!
//! One Boolean query per search: every whitespace-separated term must match
//! in at least one of the four searchable fields (name, name_prefix,
//! path_segments, content), with the spec's boosts — name 5.0, name_prefix
//! 3.0, path_segments 2.0, content 1.0 — so name matches rank above path
//! matches, which rank above content matches.

use std::collections::HashSet;
use std::path::PathBuf;

use tantivy::collector::TopDocs;
use tantivy::query::{BooleanQuery, BoostQuery, Occur, Query, TermQuery};
use tantivy::schema::{IndexRecordOption, TantivyDocument, Value};
use tantivy::{IndexReader, Term};

use crate::errors::{AppError, AppResult};
use crate::search::schema::{SearchAnalyzers, SearchFields};
use crate::types::{SearchMatchKind, SearchResult};

/// Maximum snippet length in characters.
const SNIPPET_MAX_CHARS: usize = 200;
/// Maximum edge-n-gram length (a name-prefix longer than this can never
/// match the `name_prefix` field, so the prefix probe caps out here).
const NAME_PREFIX_MAX_CHARS: usize = 20;

/// Tokenize a string with an analyzer and return the token texts.
///
/// `token_stream` requires `&mut`, so callers pass a cheap local clone of
/// the shared analyzer.
pub fn tokenize(text: &str, analyzer: &mut tantivy::tokenizer::TextAnalyzer) -> Vec<String> {
    let mut stream = analyzer.token_stream(text);
    let mut tokens = Vec::new();
    while stream.advance() {
        tokens.push(stream.token().text.clone());
    }
    tokens
}

/// Lowercase the whitespace-separated terms of a query string.
fn query_terms(query_str: &str) -> Vec<String> {
    query_str
        .split_whitespace()
        .map(|t| t.to_lowercase())
        .collect()
}

/// Build the search query: each term must match in at least one field, and
/// terms may be distributed across fields ("project" in the name + "review"
/// in the content still matches the file).
pub fn build_search_query(
    query_str: &str,
    fields: &SearchFields,
    analyzers: &SearchAnalyzers,
) -> BooleanQuery {
    let terms = query_terms(query_str);
    if terms.is_empty() {
        return BooleanQuery::new(Vec::new());
    }

    let mut top_level: Vec<(Occur, Box<dyn Query>)> = Vec::with_capacity(terms.len());
    let mut ngram_analyzer = analyzers.edge_ngram_lower.clone();

    for term in &terms {
        let mut per_term: Vec<(Occur, Box<dyn Query>)> = Vec::new();

        // name: exact word match, boost 5.0
        per_term.push((
            Occur::Should,
            Box::new(BoostQuery::new(
                Box::new(TermQuery::new(
                    Term::from_field_text(fields.name, term),
                    IndexRecordOption::WithFreqs,
                )),
                5.0,
            )),
        ));

        // name_prefix: edge n-gram prefix match, boost 3.0.
        // All n-grams of the term are required (Must): the indexed field
        // holds every prefix of the file name, so "all n-grams present" is
        // equivalent to "file name starts with the term".
        let ngrams = tokenize(term, &mut ngram_analyzer);
        if !ngrams.is_empty() {
            let ngram_clauses: Vec<(Occur, Box<dyn Query>)> = ngrams
                .iter()
                .map(|ng| {
                    (
                        Occur::Must,
                        Box::new(TermQuery::new(
                            Term::from_field_text(fields.name_prefix, ng),
                            IndexRecordOption::Basic,
                        )) as Box<dyn Query>,
                    )
                })
                .collect();
            per_term.push((
                Occur::Should,
                Box::new(BoostQuery::new(
                    Box::new(BooleanQuery::new(ngram_clauses)),
                    3.0,
                )),
            ));
        }

        // path_segments: directory-name word match, boost 2.0
        per_term.push((
            Occur::Should,
            Box::new(BoostQuery::new(
                Box::new(TermQuery::new(
                    Term::from_field_text(fields.path_segments, term),
                    IndexRecordOption::WithFreqs,
                )),
                2.0,
            )),
        ));

        // content: full-text word match, boost 1.0 (the default)
        per_term.push((
            Occur::Should,
            Box::new(TermQuery::new(
                Term::from_field_text(fields.content, term),
                IndexRecordOption::WithFreqsAndPositions,
            )),
        ));

        top_level.push((Occur::Must, Box::new(BooleanQuery::new(per_term))));
    }

    BooleanQuery::new(top_level)
}

/// Generate a line-based snippet from stored content.
///
/// Returns `(line_number, snippet_text)` for the line containing the
/// earliest case-insensitive occurrence of any query term, or `None` when
/// no term occurs in the content.
///
/// Positions are tracked in **character space** (not bytes of the
/// lowercased string): `to_lowercase()` can change a string's length
/// (e.g. `'İ'` → `"i̇"`), so byte offsets computed on the lowercased copy
/// would point at the wrong byte of the original.
pub fn generate_snippet(content: &str, query_terms: &[String]) -> Option<(u32, String)> {
    // `lower` is the lowercased content; `char_map[k]` is the index of the
    // ORIGINAL char that produced the k-th char of `lower` (a single char
    // can produce several, e.g. 'İ').
    let mut lower = String::with_capacity(content.len());
    let mut char_map: Vec<usize> = Vec::with_capacity(content.chars().count());
    for (i, ch) in content.chars().enumerate() {
        let lc: String = ch.to_lowercase().collect();
        for _ in 0..lc.chars().count() {
            char_map.push(i);
        }
        lower.push_str(&lc);
    }

    // Earliest match, in ORIGINAL char space.
    let mut earliest: Option<usize> = None;
    for term in query_terms {
        let lower_term = term.to_lowercase();
        if lower_term.is_empty() {
            continue;
        }
        if let Some(byte_pos) = lower.find(&lower_term) {
            let char_pos = lower[..byte_pos].chars().count();
            let orig = char_map[char_pos];
            earliest = Some(earliest.map_or(orig, |e| e.min(orig)));
        }
    }
    let match_char = earliest?;

    // Byte offsets for each char index (line slicing below).
    let mut byte_starts: Vec<usize> = Vec::with_capacity(content.chars().count() + 1);
    let mut byte = 0;
    for ch in content.chars() {
        byte_starts.push(byte);
        byte += ch.len_utf8();
    }
    byte_starts.push(byte);

    // Line boundaries in char space.
    let chars: Vec<char> = content.chars().collect();
    let line_start = chars[..match_char]
        .iter()
        .rposition(|&c| c == '\n')
        .map_or(0, |p| p + 1);
    let line_end = chars[match_char..]
        .iter()
        .position(|&c| c == '\n')
        .map_or(chars.len(), |p| match_char + p);

    // 1-based line number.
    let line_num = chars[..line_start].iter().filter(|&&c| c == '\n').count() as u32 + 1;

    // Line text from the ORIGINAL content (preserves case).
    let line_text = &content[byte_starts[line_start]..byte_starts[line_end]];
    let trimmed = line_text.trim();

    let snippet = if trimmed.chars().count() > SNIPPET_MAX_CHARS {
        let truncated: String = trimmed.chars().take(SNIPPET_MAX_CHARS).collect();
        format!("{truncated}…")
    } else {
        trimmed.to_string()
    };

    Some((line_num, snippet))
}

/// Determine how a document matched, mirroring the indexed fields:
/// - Name: a term is a whole word of the file name, or a prefix of it
///   (up to the n-gram cap).
/// - Path: a term is a whole word of the directory path.
/// - Content: anything else (the query guarantees a content match then).
fn match_kind_for(
    name: &str,
    path: &std::path::Path,
    terms: &[String],
    analyzers: &SearchAnalyzers,
) -> SearchMatchKind {
    let mut simple = analyzers.simple_lower.clone();
    let name_tokens = tokenize(name, &mut simple);
    let name_lower = name.to_lowercase();
    let name_hit = terms.iter().any(|t| {
        name_tokens.iter().any(|tok| tok == t)
            || t.len() <= NAME_PREFIX_MAX_CHARS && name_lower.starts_with(t.as_str())
    });
    if name_hit {
        return SearchMatchKind::Name;
    }

    let dir_str = path
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let dir_tokens = tokenize(&dir_str, &mut simple);
    if terms.iter().any(|t| dir_tokens.iter().any(|tok| tok == t)) {
        return SearchMatchKind::Path;
    }

    SearchMatchKind::Content
}

/// Execute a search over the committed index state.
///
/// Results are ranked by boosted BM25 (name matches outrank name-prefix,
/// which outrank path segments, which outrank content) and capped at
/// `limit`. Duplicate paths are impossible (one document per path), but the
/// `seen` guard keeps the result set sound if the index ever contains stale
/// duplicates.
pub fn execute_search(
    query_str: &str,
    reader: &IndexReader,
    fields: &SearchFields,
    analyzers: &SearchAnalyzers,
    limit: usize,
) -> AppResult<Vec<SearchResult>> {
    if query_str.trim().is_empty() {
        return Ok(Vec::new());
    }
    if limit == 0 {
        return Ok(Vec::new());
    }

    // See the latest committed state.
    reader
        .reload()
        .map_err(|e| AppError::Search(e.to_string()))?;
    let searcher = reader.searcher();
    let terms = query_terms(query_str);

    let query = build_search_query(query_str, fields, analyzers);
    let top_docs = searcher
        .search(&query, &TopDocs::with_limit(limit).order_by_score())
        .map_err(|e| AppError::Search(e.to_string()))?;

    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut results: Vec<SearchResult> = Vec::with_capacity(top_docs.len());

    for (_score, doc_addr) in top_docs {
        if results.len() >= limit {
            break;
        }
        let doc: TantivyDocument = searcher
            .doc(doc_addr)
            .map_err(|e| AppError::Search(e.to_string()))?;

        let path_str = doc
            .get_first(fields.path)
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let path = PathBuf::from(path_str);
        if !seen.insert(path.clone()) {
            continue;
        }

        let name = doc
            .get_first(fields.name)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let content = doc
            .get_first(fields.content)
            .and_then(|v| v.as_str())
            .unwrap_or("");

        let kind = match_kind_for(&name, &path, &terms, analyzers);
        // Snippets only make sense for content matches.
        let (line, snippet) = if kind == SearchMatchKind::Content {
            generate_snippet(content, &terms)
                .map(|(ln, sn)| (Some(ln), Some(sn)))
                .unwrap_or((None, None))
        } else {
            (None, None)
        };

        let size = doc
            .get_first(fields.size)
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let mtime_ms = doc
            .get_first(fields.mtime)
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let modified = chrono::DateTime::from_timestamp_millis(mtime_ms)
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_default();

        results.push(SearchResult {
            path,
            name,
            match_kind: kind,
            snippet,
            line,
            size,
            modified,
        });
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tantivy::{Index, doc};

    use crate::search::schema;

    /// Build a small in-RAM index with the production schema/tokenizers.
    struct IndexFixture {
        _index: Index,
        reader: IndexReader,
        fields: SearchFields,
        analyzers: SearchAnalyzers,
    }

    impl IndexFixture {
        fn build() -> Self {
            let schema = schema::build_schema();
            let index = Index::create_in_ram(schema.clone());
            schema::register_tokenizers(&index);
            let fields = schema::extract_fields(&index.schema()).unwrap();
            let analyzers = SearchAnalyzers {
                simple_lower: schema::simple_lower_analyzer(),
                edge_ngram_lower: schema::edge_ngram_lower_analyzer(),
            };
            let reader = index.reader().unwrap();
            IndexFixture {
                _index: index,
                reader,
                fields,
                analyzers,
            }
        }

        fn add(&mut self, path: &str, content: &str) {
            let path_buf = std::path::Path::new(path);
            let name = path_buf
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let dir_str = path_buf
                .parent()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let mut writer = self._index.writer(15_000_000).expect("writer");
            writer
                .add_document(doc!(
                    self.fields.path => path,
                    self.fields.name => name,
                    self.fields.name_prefix => name,
                    self.fields.path_segments => dir_str,
                    self.fields.content => content,
                    self.fields.mtime => 1_700_000_000_000i64,
                    self.fields.size => content.len() as u64,
                ))
                .expect("add_document");
            writer.commit().expect("commit");
            self.reader.reload().expect("reload");
        }
    }

    #[test]
    fn test_name_search_exact() {
        let mut fx = IndexFixture::build();
        fx.add("/docs/meeting_notes.md", "nothing interesting here");
        fx.add("/docs/other.md", "unrelated");

        let res = execute_search("meeting", &fx.reader, &fx.fields, &fx.analyzers, 50).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].path.to_string_lossy(), "/docs/meeting_notes.md");
        assert_eq!(res[0].match_kind, SearchMatchKind::Name);
    }

    #[test]
    fn test_name_search_prefix() {
        let mut fx = IndexFixture::build();
        fx.add("/docs/meeting_notes.md", "nothing interesting here");

        let res = execute_search("meet", &fx.reader, &fx.fields, &fx.analyzers, 50).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].path.to_string_lossy(), "/docs/meeting_notes.md");
        // Prefix matches count as name matches.
        assert_eq!(res[0].match_kind, SearchMatchKind::Name);
    }

    #[test]
    fn test_path_segment_search() {
        let mut fx = IndexFixture::build();
        fx.add("/docs/work/notes.md", "just some notes");
        fx.add("/docs/other/notes.md", "just some notes");

        let res = execute_search("work", &fx.reader, &fx.fields, &fx.analyzers, 50).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].path.to_string_lossy(), "/docs/work/notes.md");
        assert_eq!(res[0].match_kind, SearchMatchKind::Path);
    }

    #[test]
    fn test_content_search() {
        let mut fx = IndexFixture::build();
        fx.add("/docs/notes.md", "The quick brown fox");

        let res = execute_search("quick", &fx.reader, &fx.fields, &fx.analyzers, 50).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].match_kind, SearchMatchKind::Content);
        assert!(res[0].snippet.is_some());
        assert_eq!(res[0].line, Some(1));
    }

    #[test]
    fn test_snippet_line_number() {
        let content = "line1\nline2 match\nline3";
        let (line, snippet) = generate_snippet(content, &["match".to_string()]).unwrap();
        assert_eq!(line, 2);
        assert_eq!(snippet, "line2 match");
    }

    #[test]
    fn test_snippet_truncation() {
        let long = "a".repeat(300);
        let content = format!("{long} findme");
        let (line, snippet) = generate_snippet(&content, &["findme".to_string()]).unwrap();
        assert_eq!(line, 1);
        assert_eq!(snippet.chars().count(), SNIPPET_MAX_CHARS + 1); // 200 + '…'
        assert!(snippet.ends_with('…'));
    }

    #[test]
    fn test_snippet_no_match_returns_none() {
        assert_eq!(generate_snippet("hello world", &["xyz".to_string()]), None);
    }

    #[test]
    fn test_snippet_crlf_content() {
        let content = "line1\r\nline2 match\r\nline3";
        let (line, snippet) = generate_snippet(content, &["match".to_string()]).unwrap();
        assert_eq!(line, 2);
        assert_eq!(snippet, "line2 match");
        assert!(!snippet.contains('\r'));
    }

    #[test]
    fn test_snippet_unicode_positions() {
        // 'İ' (U+0130) lowercases to TWO chars ("i̇"), shifting byte offsets
        // in the lowercased copy. A naïve byte-offset approach on the
        // lowercased string would slice the wrong bytes of the original.
        let content = "İstanbul notes\nsecond line match";
        let (line, snippet) = generate_snippet(content, &["match".to_string()]).unwrap();
        assert_eq!(line, 2);
        assert_eq!(snippet, "second line match");
    }

    #[test]
    fn test_name_match_above_content() {
        let mut fx = IndexFixture::build();
        // Name AND content both contain "project".
        fx.add("/docs/project_plan.md", "this is a project file");
        // Content only.
        fx.add("/docs/notes.md", "another project reference");

        let res = execute_search("project", &fx.reader, &fx.fields, &fx.analyzers, 50).unwrap();
        assert_eq!(res.len(), 2);
        // The name match ranks first (boost 5 > 1) and is labelled Name.
        assert_eq!(res[0].path.to_string_lossy(), "/docs/project_plan.md");
        assert_eq!(res[0].match_kind, SearchMatchKind::Name);
        assert_eq!(res[1].match_kind, SearchMatchKind::Content);
    }

    #[test]
    fn test_multi_word_query() {
        let mut fx = IndexFixture::build();
        // "project" matches the name, "review" matches the content — the
        // terms are distributed across fields.
        fx.add("/docs/project_plan.md", "quarterly review");
        fx.add("/docs/other.md", "nothing at all");

        let res =
            execute_search("project review", &fx.reader, &fx.fields, &fx.analyzers, 50).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].path.to_string_lossy(), "/docs/project_plan.md");
        assert_eq!(res[0].match_kind, SearchMatchKind::Name);
    }

    #[test]
    fn test_query_special_chars_safe() {
        let mut fx = IndexFixture::build();
        fx.add("/docs/hello.md", "hello world");
        fx.add("/docs/world.md", "hello world");

        // Must not panic; the raw term simply matches nothing.
        let res = execute_search(
            "hello(world)*test?:",
            &fx.reader,
            &fx.fields,
            &fx.analyzers,
            50,
        )
        .unwrap();
        assert!(res.is_empty());
    }

    #[test]
    fn test_query_empty_returns_empty() {
        let mut fx = IndexFixture::build();
        fx.add("/docs/a.md", "x");
        assert!(
            execute_search("", &fx.reader, &fx.fields, &fx.analyzers, 50)
                .unwrap()
                .is_empty()
        );
        assert!(
            execute_search("   ", &fx.reader, &fx.fields, &fx.analyzers, 50)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn test_result_cap() {
        let mut fx = IndexFixture::build();
        for i in 0..60 {
            fx.add(&format!("/docs/file_{i:02}.md"), "matching content here");
        }
        let res = execute_search("matching", &fx.reader, &fx.fields, &fx.analyzers, 50).unwrap();
        assert_eq!(res.len(), 50);
    }

    #[test]
    fn test_unicode_filename() {
        let mut fx = IndexFixture::build();
        fx.add("/docs/Résumé.md", "curriculum vitae");

        let res = execute_search("résumé", &fx.reader, &fx.fields, &fx.analyzers, 50).unwrap();
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].match_kind, SearchMatchKind::Name);
    }
}
