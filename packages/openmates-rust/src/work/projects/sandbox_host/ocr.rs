//! Explicit OCR of one authorized source page in a confined media workspace.
use super::ops::OpOutcome;
use super::tree::ProjectTree;
use super::video_edit::MediaExecutor;
use super::*;
use std::time::Duration;
use zeroize::Zeroizing;

const MAX_SOURCE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_RENDERED_BYTES: usize = 6 * 1024 * 1024;
const MAX_TEXT_BYTES: usize = 256 * 1024;

pub(super) struct OcrPlan {
    path: String,
    revision: Value,
    embed_id: Value,
    page: u64,
    language: &'static str,
    operation_id: String,
    pdf: bool,
    process: MediaExecutor,
}

impl OcrPlan {
    pub(super) fn stage(tree: &mut ProjectTree, args: &Value) -> HostedResult<Self> {
        let path = normalize_path(&args["path"])?;
        let source = tree.media_plan(&json!({"path": path}))?;
        if source["revision"] != args["revision"] || source["embed_id"] != args["embed_id"] {
            return refused("media_head_changed");
        }
        let media = tree.media.get(&path).ok_or(Error::Protocol)?;
        let (file, pdf) = media.open_image_or_pdf(&tree.root, &path)?;
        let page = args["page"].as_u64().ok_or(Error::Protocol)?;
        if page == 0 || page > 2_000 || (!pdf && page != 1) {
            return refused("invalid_ocr_page");
        }
        let language = match args["language"].as_str().ok_or(Error::Protocol)? {
            "eng" => "eng",
            "deu" => "deu",
            _ => return refused("unsupported_ocr_language"),
        };
        let operation_id = args["operation_id"]
            .as_str()
            .ok_or(Error::Protocol)?
            .to_owned();
        let process = MediaExecutor::new()?;
        process.stage_source("source", file, MAX_SOURCE_BYTES)?;
        Ok(Self {
            path,
            revision: source["revision"].clone(),
            embed_id: source["embed_id"].clone(),
            page,
            language,
            operation_id,
            pdf,
            process,
        })
    }

    pub(super) fn extract(&self) -> HostedResult<Zeroizing<String>> {
        let input = if self.pdf {
            let page = self.page.to_string();
            let args = [
                "/usr/bin/pdftocairo",
                "-png",
                "-singlefile",
                "-scale-to",
                "1800",
                "-f",
                &page,
                "-l",
                &page,
                "source",
                "-",
            ]
            .map(str::to_owned);
            let rendered = self
                .process
                .media_command(&args, Duration::from_secs(12), MAX_RENDERED_BYTES)
                .map_err(|_| HostedFileError::Refused("ocr_page_render_failed"))?;
            self.process.stage_source(
                "page.png",
                rendered.as_slice(),
                MAX_RENDERED_BYTES as u64,
            )?;
            "page.png"
        } else {
            "source"
        };
        let args = ["/usr/bin/tesseract", input, "stdout", "-l", self.language].map(str::to_owned);
        let text = self
            .process
            .media_command(&args, Duration::from_secs(15), MAX_TEXT_BYTES)
            .map_err(|_| HostedFileError::Refused("ocr_processing_failed"))?;
        let text = Zeroizing::new(String::from_utf8(text).map_err(|_| Error::Protocol)?);
        if text.trim().is_empty() {
            return refused("ocr_no_text");
        }
        Ok(text)
    }

    pub(super) fn save(self, tree: &mut ProjectTree, content: &str) -> HostedResult<OpOutcome> {
        let source = tree.media_plan(&json!({"path": self.path}))?;
        if source["revision"] != self.revision || source["embed_id"] != self.embed_id {
            return refused("media_head_changed");
        }
        let path = if self.pdf {
            format!("{}.page-{}.ocr.txt", self.path, self.page)
        } else {
            format!("{}.ocr.txt", self.path)
        };
        tree.run_op(
            "create_file",
            &json!({
                "path": path, "content": content, "operation_id": self.operation_id,
            }),
        )
    }
}
