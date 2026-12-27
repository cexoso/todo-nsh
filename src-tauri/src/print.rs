use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PrinterInfo {
    pub name: String,
    pub display_name: String,
    pub is_default: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PrintResult {
    pub success: bool,
    pub failure_reason: String,
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PrintOptions {
    pub device_name: Option<String>,
    pub title: Option<String>,
    pub markdown: Option<String>,
    pub copies: Option<u32>,
    pub duplex: Option<String>,
}

#[cfg(windows)]
mod win {
    use std::collections::{BTreeSet, HashMap};
    use std::ptr;
    use std::sync::OnceLock;

    use regex::Regex;
    use windows_sys::Win32::Foundation::{COLORREF, HANDLE, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateDCW, CreateFontW, CreatePen, DeleteDC, DeleteObject, DrawTextW, GetDeviceCaps,
        LineTo, MoveToEx, SelectObject, SetBkMode, SetTextColor, DEVMODEW, DEFAULT_CHARSET,
        DM_DUPLEX, DMDUP_SIMPLEX, DMDUP_VERTICAL, DM_OUT_BUFFER, DT_CALCRECT, DT_LEFT,
        DT_WORDBREAK, FW_BOLD, FW_NORMAL, HDC, HFONT, HGDIOBJ, HORZRES, LOGPIXELSX, LOGPIXELSY,
        PS_SOLID, TRANSPARENT, VERTRES,
    };
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, DocumentPropertiesW, EnumPrintersW, GetDefaultPrinterW, OpenPrinterW,
        PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL, PRINTER_INFO_4W,
    };
    use windows_sys::Win32::Storage::Xps::{DOCINFOW, EndDoc, EndPage, StartDocW, StartPage};

    use super::{PrintOptions, PrintResult, PrinterInfo};
    use crate::markdown::strip_frontmatter;

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn wide_trimmed(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    pub fn list_printers() -> Vec<PrinterInfo> {
        let mut printers = Vec::new();
        let default_name = default_printer_name();
        unsafe {
            let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
            let mut needed = 0u32;
            let mut returned = 0u32;
            EnumPrintersW(
                flags,
                ptr::null(),
                4,
                ptr::null_mut(),
                0,
                &mut needed,
                &mut returned,
            );
            if needed == 0 {
                return printers;
            }
            let mut buf = vec![0u8; needed as usize];
            let ok = EnumPrintersW(
                flags,
                ptr::null(),
                4,
                buf.as_mut_ptr(),
                needed,
                &mut needed,
                &mut returned,
            );
            if ok == 0 || returned == 0 {
                return printers;
            }
            let infos =
                std::slice::from_raw_parts(buf.as_ptr() as *const PRINTER_INFO_4W, returned as usize);
            let mut seen = BTreeSet::new();
            for info in infos {
                let name = pcwstr_to_string(info.pPrinterName);
                if name.is_empty() || !seen.insert(name.clone()) {
                    continue;
                }
                let is_default = default_name
                    .as_deref()
                    .map(|d| d.eq_ignore_ascii_case(&name))
                    .unwrap_or(false);
                printers.push(PrinterInfo {
                    display_name: name.clone(),
                    name,
                    is_default,
                });
            }
        }
        printers
    }

    unsafe fn pcwstr_to_string(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while *p.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(p, len);
        String::from_utf16_lossy(slice)
    }

    fn default_printer_name() -> Option<String> {
        unsafe {
            let mut size = 0u32;
            GetDefaultPrinterW(ptr::null_mut(), &mut size);
            if size == 0 {
                return None;
            }
            let mut buf = vec![0u16; size as usize];
            let ok = GetDefaultPrinterW(buf.as_mut_ptr(), &mut size);
            if ok == 0 {
                return None;
            }
            let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
            Some(String::from_utf16_lossy(&buf[..end]))
        }
    }

    // ---------------- Markdown 解析 ----------------

    enum Block {
        Heading(u8, String),
        Paragraph(String),
        ListItem(String),
        Quote(String),
        Code(String),
        Rule,
    }

    fn link_re() -> &'static Regex {
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| Regex::new(r"!?\[([^\]]*)\]\([^)]*\)").unwrap())
    }
    fn bold_re() -> &'static Regex {
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| Regex::new(r"\*\*([^*]+)\*\*").unwrap())
    }
    fn bold2_re() -> &'static Regex {
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| Regex::new(r"__([^_]+)__").unwrap())
    }
    fn code_inline_re() -> &'static Regex {
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| Regex::new(r"`([^`]+)`").unwrap())
    }

    fn strip_inline(s: &str) -> String {
        let mut t = link_re().replace_all(s, "$1").to_string();
        t = bold_re().replace_all(&t, "$1").to_string();
        t = bold2_re().replace_all(&t, "$1").to_string();
        t = code_inline_re().replace_all(&t, "$1").to_string();
        t = t.replace('*', "").replace('`', "");
        t
    }

    fn parse_heading(line: &str) -> Option<(u8, &str)> {
        let trimmed = line.trim_start();
        let hashes = trimmed.chars().take_while(|c| *c == '#').count();
        if hashes == 0 || hashes > 6 {
            return None;
        }
        let rest = &trimmed[hashes..];
        if rest.is_empty() {
            return Some((hashes as u8, ""));
        }
        if !rest.starts_with(' ') && !rest.starts_with('\t') {
            return None;
        }
        Some((hashes as u8, rest.trim()))
    }

    fn parse_numbered(line: &str) -> Option<(String, &str)> {
        let digits: String = line.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            return None;
        }
        let rest = &line[digits.len()..];
        if let Some(r) = rest.strip_prefix(". ") {
            return Some((format!("{}. ", digits), r));
        }
        if let Some(r) = rest.strip_prefix(") ") {
            return Some((format!("{}. ", digits), r));
        }
        None
    }

    fn parse_blocks(markdown: &str) -> Vec<Block> {
        let body = strip_frontmatter(markdown);
        let lines: Vec<&str> = body.lines().collect();
        let mut blocks = Vec::new();
        let mut para: Vec<String> = Vec::new();
        let mut in_code = false;

        let flush_para = |para: &mut Vec<String>, blocks: &mut Vec<Block>| {
            if !para.is_empty() {
                blocks.push(Block::Paragraph(para.join(" ")));
                para.clear();
            }
        };

        for raw_line in lines {
            let line = raw_line.trim_end();
            let trimmed = line.trim();
            if trimmed.starts_with("```") {
                flush_para(&mut para, &mut blocks);
                in_code = !in_code;
                continue;
            }
            if in_code {
                blocks.push(Block::Code(line.to_string()));
                continue;
            }
            if trimmed.is_empty() {
                flush_para(&mut para, &mut blocks);
                continue;
            }
            if let Some((level, text)) = parse_heading(trimmed) {
                flush_para(&mut para, &mut blocks);
                blocks.push(Block::Heading(level, strip_inline(text)));
                continue;
            }
            if trimmed == "---" || trimmed == "***" || trimmed == "___" {
                flush_para(&mut para, &mut blocks);
                blocks.push(Block::Rule);
                continue;
            }
            if trimmed.starts_with('|') {
                // 表格：跳过纯分隔行，其余按等宽单行输出
                if trimmed
                    .chars()
                    .all(|c| c == '-' || c == ':' || c == '|' || c == ' ')
                {
                    continue;
                }
                flush_para(&mut para, &mut blocks);
                blocks.push(Block::Code(strip_inline(trimmed)));
                continue;
            }
            if let Some(rest) = trimmed
                .strip_prefix("- ")
                .or_else(|| trimmed.strip_prefix("* "))
                .or_else(|| trimmed.strip_prefix("+ "))
            {
                flush_para(&mut para, &mut blocks);
                blocks.push(Block::ListItem(format!("• {}", strip_inline(rest))));
                continue;
            }
            if trimmed
                .chars()
                .next()
                .map(|c| c.is_ascii_digit())
                .unwrap_or(false)
            {
                if let Some((marker, rest)) = parse_numbered(trimmed) {
                    flush_para(&mut para, &mut blocks);
                    blocks.push(Block::ListItem(format!("{}{}", marker, strip_inline(rest))));
                    continue;
                }
            }
            if let Some(rest) = trimmed.strip_prefix("> ") {
                flush_para(&mut para, &mut blocks);
                blocks.push(Block::Quote(strip_inline(rest)));
                continue;
            }
            para.push(strip_inline(trimmed));
        }
        flush_para(&mut para, &mut blocks);
        blocks
    }

    // ---------------- GDI 绘制 ----------------

    struct PageState {
        y: i32,
        page_w: i32,
        page_h: i32,
        margin_l: i32,
        margin_r: i32,
        margin_t: i32,
        margin_b: i32,
        dpi_y: i32,
    }

    struct FontCache {
        fonts: HashMap<(i32, bool, bool), HFONT>,
    }

    impl FontCache {
        fn new() -> Self {
            FontCache {
                fonts: HashMap::new(),
            }
        }
        unsafe fn get(&mut self, _hdc: HDC, pt_10: i32, bold: bool, mono: bool, dpi_y: i32) -> HFONT {
            let key = (pt_10, bold, mono);
            if let Some(f) = self.fonts.get(&key) {
                return *f;
            }
            let px = ((pt_10 as f64 / 10.0) * (dpi_y as f64) / 72.0).round() as i32;
            let height = -px.max(1);
            let face = if mono { "Consolas" } else { "Microsoft YaHei" };
            let face_w = to_wide(face);
            let weight = if bold { FW_BOLD } else { FW_NORMAL };
            let font = CreateFontW(
                height,
                0,
                0,
                0,
                weight as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET as u32,
                0,
                0,
                0,
                0,
                face_w.as_ptr(),
            );
            self.fonts.insert(key, font);
            font
        }
        unsafe fn clear(&mut self) {
            for (_, f) in self.fonts.drain() {
                if !f.is_null() {
                    DeleteObject(f as HGDIOBJ);
                }
            }
        }
    }

    const TEXT_COLOR: COLORREF = 43 | (49 << 8) | (57 << 16);
    const MUTED_COLOR: COLORREF = 110 | (116 << 8) | (126 << 16);
    const LINE_COLOR: COLORREF = 227 | (230 << 8) | (235 << 16);

    unsafe fn new_page(hdc: HDC, state: &mut PageState) {
        StartPage(hdc);
        state.y = state.margin_t;
    }

    unsafe fn draw_line(
        hdc: HDC,
        x1: i32,
        y: i32,
        x2: i32,
        color: COLORREF,
    ) {
        let pen = CreatePen(PS_SOLID, 1, color);
        let old = SelectObject(hdc, pen as HGDIOBJ);
        MoveToEx(hdc, x1, y, ptr::null_mut());
        LineTo(hdc, x2, y);
        SelectObject(hdc, old);
        DeleteObject(pen as HGDIOBJ);
    }

    #[allow(clippy::too_many_arguments)]
    unsafe fn draw_text_block(
        hdc: HDC,
        fonts: &mut FontCache,
        state: &mut PageState,
        text: &str,
        pt_10: i32,
        bold: bool,
        mono: bool,
        indent: i32,
        space_before: i32,
        space_after: i32,
        color: COLORREF,
    ) -> i32 {
        let font = fonts.get(hdc, pt_10, bold, mono, state.dpi_y);
        let old_font = SelectObject(hdc, font as HGDIOBJ);
        SetBkMode(hdc, TRANSPARENT as i32);
        SetTextColor(hdc, color);

        let wide = wide_trimmed(text);
        let len = wide.len() as i32;
        let left = state.margin_l + indent;
        let right = state.page_w - state.margin_r;
        let content_w = right - left;

        if state.y > state.margin_t {
            state.y += space_before;
        }

        // 测量高度
        let mut rect = RECT {
            left,
            top: state.y,
            right: left + content_w.max(10),
            bottom: state.y,
        };
        DrawTextW(
            hdc,
            wide.as_ptr(),
            len,
            &mut rect,
            DT_CALCRECT | DT_WORDBREAK | DT_LEFT,
        );
        let mut height = (rect.bottom - rect.top).max(1);

        // 超过页面则换页
        if state.y + height > state.page_h - state.margin_b && state.y > state.margin_t {
            EndPage(hdc);
            new_page(hdc, state);
            rect = RECT {
                left,
                top: state.y,
                right: left + content_w.max(10),
                bottom: state.y,
            };
            DrawTextW(
                hdc,
                wide.as_ptr(),
                len,
                &mut rect,
                DT_CALCRECT | DT_WORDBREAK | DT_LEFT,
            );
            height = (rect.bottom - rect.top).max(1);
        }

        if !text.is_empty() && len > 0 {
            let mut draw_rect = RECT {
                left,
                top: state.y,
                right: left + content_w.max(10),
                bottom: state.y + height,
            };
            DrawTextW(
                hdc,
                wide.as_ptr(),
                len,
                &mut draw_rect,
                DT_WORDBREAK | DT_LEFT,
            );
        }

        state.y += height;
        let bottom_y = state.y;
        state.y += space_after;
        SelectObject(hdc, old_font);
        bottom_y
    }

    pub fn print_markdown(options: &PrintOptions) -> Result<PrintResult, String> {
        let device_name = options
            .device_name
            .clone()
            .filter(|s| !s.trim().is_empty())
            .or_else(default_printer_name)
            .ok_or_else(|| "未找到可用的打印机".to_string())?;
        let title = options
            .title
            .clone()
            .unwrap_or_else(|| "待办".to_string());
        let markdown = options.markdown.clone().unwrap_or_default();
        let copies = options.copies.unwrap_or(1).clamp(1, 99);
        let long_edge = options
            .duplex
            .as_deref()
            .map(|d| d == "longEdge")
            .unwrap_or(false);

        let device_w = to_wide(&device_name);
        let driver_w = to_wide("WINSPOOL");

        unsafe {
            let mut hprinter: HANDLE = ptr::null_mut();
            if OpenPrinterW(device_w.as_ptr(), &mut hprinter, ptr::null()) == 0 {
                return Err(format!("无法打开打印机：{}", device_name));
            }

            // 获取并修改 DEVMODE（双面设置）
            let size = DocumentPropertiesW(
                ptr::null_mut(),
                hprinter,
                device_w.as_ptr(),
                ptr::null_mut(),
                ptr::null(),
                0,
            );
            let mut devmode_buf: Vec<u8> = if size > 0 {
                vec![0u8; size as usize]
            } else {
                Vec::new()
            };
            let mut devmode_ptr: *const DEVMODEW = ptr::null();
            if size > 0 {
                let r = DocumentPropertiesW(
                    ptr::null_mut(),
                    hprinter,
                    device_w.as_ptr(),
                    devmode_buf.as_mut_ptr() as *mut DEVMODEW,
                    ptr::null(),
                    DM_OUT_BUFFER,
                );
                if r >= 0 {
                    let dm = &mut *(devmode_buf.as_mut_ptr() as *mut DEVMODEW);
                    dm.dmFields |= DM_DUPLEX;
                    dm.dmDuplex = if long_edge {
                        DMDUP_VERTICAL
                    } else {
                        DMDUP_SIMPLEX
                    };
                    devmode_ptr = devmode_buf.as_ptr() as *const DEVMODEW;
                }
            }
            ClosePrinter(hprinter);

            let hdc = CreateDCW(
                driver_w.as_ptr(),
                device_w.as_ptr(),
                ptr::null(),
                devmode_ptr,
            );
            if hdc.is_null() {
                return Err(format!("无法创建打印上下文：{}", device_name));
            }

            let dpi_x = GetDeviceCaps(hdc, LOGPIXELSX as i32).max(96);
            let dpi_y = GetDeviceCaps(hdc, LOGPIXELSY as i32).max(96);
            let mut page_w = GetDeviceCaps(hdc, HORZRES as i32);
            let mut page_h = GetDeviceCaps(hdc, VERTRES as i32);
            if page_w <= 0 || page_h <= 0 {
                page_w = ((210.0 / 25.4) * dpi_x as f64).round() as i32;
                page_h = ((297.0 / 25.4) * dpi_y as f64).round() as i32;
            }
            let mm_x = |mm: f64| (mm / 25.4 * dpi_x as f64).round() as i32;
            let mm_y = |mm: f64| (mm / 25.4 * dpi_y as f64).round() as i32;

            let mut state = PageState {
                y: mm_y(16.0),
                page_w,
                page_h,
                margin_l: mm_x(14.0),
                margin_r: mm_x(14.0),
                margin_t: mm_y(16.0),
                margin_b: mm_y(16.0),
                dpi_y,
            };

            let blocks = parse_blocks(&markdown);
            let title_w = to_wide(&title);
            let doc_info = DOCINFOW {
                cbSize: std::mem::size_of::<DOCINFOW>() as i32,
                lpszDocName: title_w.as_ptr(),
                lpszOutput: ptr::null(),
                lpszDatatype: ptr::null(),
                fwType: 0,
            };
            if StartDocW(hdc, &doc_info) <= 0 {
                DeleteDC(hdc);
                return Err("启动打印任务失败".to_string());
            }

            let mut fonts = FontCache::new();
            let scale = |px: i32| -> i32 { ((px as f64) * dpi_y as f64 / 96.0).round() as i32 };
            let content_w = state.page_w - state.margin_l - state.margin_r;

            for _copy in 0..copies {
                new_page(hdc, &mut state);
                for block in &blocks {
                    match block {
                        Block::Heading(level, text) => {
                            let (pt, before, after) = match level {
                                1 => (180, 0, 6),
                                2 => (140, 12, 5),
                                3 => (120, 10, 4),
                                _ => (110, 8, 4),
                            };
                            let bottom = draw_text_block(
                                hdc,
                                &mut fonts,
                                &mut state,
                                text,
                                pt,
                                true,
                                false,
                                0,
                                scale(before),
                                scale(after),
                                TEXT_COLOR,
                            );
                            // 标题下划线
                            let line_y = bottom + scale(4);
                            if line_y < state.page_h - state.margin_b {
                                draw_line(
                                    hdc,
                                    state.margin_l,
                                    line_y,
                                    state.margin_l + content_w,
                                    LINE_COLOR,
                                );
                                state.y = line_y + scale(6);
                            }
                        }
                        Block::Paragraph(text) => {
                            draw_text_block(
                                hdc,
                                &mut fonts,
                                &mut state,
                                text,
                                105,
                                false,
                                false,
                                0,
                                scale(4),
                                scale(6),
                                TEXT_COLOR,
                            );
                        }
                        Block::ListItem(text) => {
                            draw_text_block(
                                hdc,
                                &mut fonts,
                                &mut state,
                                text,
                                105,
                                false,
                                false,
                                scale(16),
                                scale(2),
                                scale(3),
                                TEXT_COLOR,
                            );
                        }
                        Block::Quote(text) => {
                            draw_text_block(
                                hdc,
                                &mut fonts,
                                &mut state,
                                text,
                                105,
                                false,
                                false,
                                scale(14),
                                scale(4),
                                scale(4),
                                MUTED_COLOR,
                            );
                        }
                        Block::Code(text) => {
                            draw_text_block(
                                hdc,
                                &mut fonts,
                                &mut state,
                                text,
                                90,
                                false,
                                true,
                                scale(12),
                                scale(1),
                                scale(2),
                                TEXT_COLOR,
                            );
                        }
                        Block::Rule => {
                            let line_y = state.y + scale(6);
                            if line_y < state.page_h - state.margin_b {
                                draw_line(
                                    hdc,
                                    state.margin_l,
                                    line_y,
                                    state.margin_l + content_w,
                                    LINE_COLOR,
                                );
                                state.y = line_y + scale(10);
                            }
                        }
                    }
                }
                EndPage(hdc);
            }

            fonts.clear();
            let end_result = EndDoc(hdc);
            DeleteDC(hdc);
            if end_result <= 0 {
                return Err("提交打印任务失败".to_string());
            }
            Ok(PrintResult {
                success: true,
                failure_reason: String::new(),
            })
        }
    }
}

pub fn list_printers() -> Vec<PrinterInfo> {
    #[cfg(windows)]
    {
        win::list_printers()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

pub fn print_markdown(options: &PrintOptions) -> Result<PrintResult, String> {
    #[cfg(windows)]
    {
        win::print_markdown(options)
    }
    #[cfg(not(windows))]
    {
        let _ = options;
        Err("当前系统不支持打印".to_string())
    }
}
