//! Tantivy schema, tokenizers, and field handles for the global search index.
//!
//! One document per indexed file. The `path` field is the dedup key:
//! documents are deleted by term on `path` and updated delete-then-add
//! (tantivy has no in-place update).

use crate::errors::{AppError, AppResult};
use tantivy::Index;
use tantivy::schema::{
    Field, IndexRecordOption, NumericOptions, STRING, Schema, TextFieldIndexing, TextOptions,
};
use tantivy::tokenizer::{LowerCaser, NgramTokenizer, SimpleTokenizer, TextAnalyzer};

/// Minimum edge-n-gram length for filename prefix matching.
const NAME_NGRAM_MIN: usize = 2;
/// Maximum edge-n-gram length for filename prefix matching.
const NAME_NGRAM_MAX: usize = 20;

/// Handles to the schema's fields. `Field` is `Copy`, so this struct is too.
#[derive(Debug, Clone, Copy)]
pub struct SearchFields {
    /// Absolute path — dedup key, stored.
    pub path: Field,
    /// File name — word-level matching, stored.
    pub name: Field,
    /// File name — edge n-grams for prefix matching.
    pub name_prefix: Field,
    /// Directory-name segments of the path.
    pub path_segments: Field,
    /// File content — full-text matching, stored (snippet source).
    pub content: Field,
    /// Modification time (milliseconds since Unix epoch).
    pub mtime: Field,
    /// File size in bytes.
    pub size: Field,
}

/// Tokenizer analyzers kept for query-time tokenization (the edge n-gram
/// analyzer must run on query terms to produce the matching n-gram terms).
#[derive(Clone)]
pub struct SearchAnalyzers {
    /// SimpleTokenizer + LowerCaser. Used for `name`, `path_segments`, `content`.
    pub simple_lower: TextAnalyzer,
    /// Edge n-grams (2–20) + LowerCaser. Used for `name_prefix`.
    pub edge_ngram_lower: TextAnalyzer,
}

/// "simple_lower": split on non-alphanumeric, lowercase.
pub fn simple_lower_analyzer() -> TextAnalyzer {
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(LowerCaser)
        .build()
}

/// "edge_ngram_lower": leading n-grams of length 2–20, lowercased.
/// Generates all prefixes of the input string, e.g. `"meeting_notes.md"`
/// yields `"me"`, `"mee"`, `"meet"`, … up to 20 characters.
pub fn edge_ngram_lower_analyzer() -> TextAnalyzer {
    let ngram = NgramTokenizer::prefix_only(NAME_NGRAM_MIN, NAME_NGRAM_MAX)
        .expect("valid n-gram range (2..=20)");
    TextAnalyzer::builder(ngram).filter(LowerCaser).build()
}

/// Register the custom tokenizers on a fresh index.
pub fn register_tokenizers(index: &Index) {
    index
        .tokenizers()
        .register("simple_lower", simple_lower_analyzer());
    index
        .tokenizers()
        .register("edge_ngram_lower", edge_ngram_lower_analyzer());
}

/// Build the search schema (7 fields).
pub fn build_schema() -> Schema {
    let mut builder = Schema::builder();

    // path: single-token exact match + stored (dedup key, returned in results).
    builder.add_text_field("path", STRING.set_stored());

    // name: word-level filename matching, stored.
    builder.add_text_field(
        "name",
        TextOptions::default()
            .set_indexing_options(
                TextFieldIndexing::default()
                    .set_tokenizer("simple_lower")
                    .set_index_option(IndexRecordOption::WithFreqsAndPositions),
            )
            .set_stored(),
    );

    // name_prefix: edge n-gram prefix matching, not stored (name covers display).
    builder.add_text_field(
        "name_prefix",
        TextOptions::default().set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer("edge_ngram_lower")
                .set_index_option(IndexRecordOption::Basic),
        ),
    );

    // path_segments: directory-name matching, not stored (path covers display).
    builder.add_text_field(
        "path_segments",
        TextOptions::default().set_indexing_options(
            TextFieldIndexing::default()
                .set_tokenizer("simple_lower")
                .set_index_option(IndexRecordOption::WithFreqs),
        ),
    );

    // content: full-text matching, stored (snippets are read from the index,
    // not re-read from disk — the file may have changed or vanished).
    builder.add_text_field(
        "content",
        TextOptions::default()
            .set_indexing_options(
                TextFieldIndexing::default()
                    .set_tokenizer("simple_lower")
                    .set_index_option(IndexRecordOption::WithFreqsAndPositions),
            )
            .set_stored(),
    );

    // mtime: milliseconds since Unix epoch (staleness signal).
    builder.add_i64_field(
        "mtime",
        NumericOptions::default()
            .set_indexed()
            .set_stored()
            .set_fast(),
    );

    // size: bytes (staleness signal, displayed in results).
    builder.add_u64_field(
        "size",
        NumericOptions::default()
            .set_indexed()
            .set_stored()
            .set_fast(),
    );

    builder.build()
}

/// Look up the schema's fields by name. Fails when a field is missing
/// (which means the on-disk schema does not match this version of the app).
pub fn extract_fields(schema: &Schema) -> AppResult<SearchFields> {
    let get = |name: &str| -> AppResult<Field> {
        schema
            .get_field(name)
            .map_err(|_| AppError::Search(format!("search schema is missing field `{name}`")))
    };
    Ok(SearchFields {
        path: get("path")?,
        name: get("name")?,
        name_prefix: get("name_prefix")?,
        path_segments: get("path_segments")?,
        content: get("content")?,
        mtime: get("mtime")?,
        size: get("size")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_has_all_fields() {
        let schema = build_schema();
        for name in [
            "path",
            "name",
            "name_prefix",
            "path_segments",
            "content",
            "mtime",
            "size",
        ] {
            assert!(schema.get_field(name).is_ok(), "missing field `{name}`");
        }
        assert_eq!(schema.num_fields(), 7);
    }

    #[test]
    fn tokenizers_registered() {
        let index = Index::create_in_ram(build_schema());
        register_tokenizers(&index);
        assert!(index.tokenizers().get("simple_lower").is_some());
        assert!(index.tokenizers().get("edge_ngram_lower").is_some());
    }

    #[test]
    fn simple_lower_tokenizes_and_lowercases() {
        let mut analyzer = simple_lower_analyzer();
        let mut stream = analyzer.token_stream("Meeting-Notes.MD");
        let mut tokens = Vec::new();
        while stream.advance() {
            tokens.push(stream.token().text.clone());
        }
        assert_eq!(tokens, ["meeting", "notes", "md"]);
    }

    #[test]
    fn edge_ngram_yields_prefixes() {
        let mut analyzer = edge_ngram_lower_analyzer();
        let mut stream = analyzer.token_stream("AB.cd");
        let mut tokens = Vec::new();
        while stream.advance() {
            tokens.push(stream.token().text.clone());
        }
        // All leading n-grams of length 2..=20 of "ab.cd" (lowercased).
        assert_eq!(tokens, ["ab", "ab.", "ab.c", "ab.cd"]);
    }

    #[test]
    fn extract_fields_roundtrip() {
        let schema = build_schema();
        let fields = extract_fields(&schema).unwrap();
        assert_eq!(schema.get_field_name(fields.path), "path");
        assert_eq!(schema.get_field_name(fields.content), "content");
    }
}
