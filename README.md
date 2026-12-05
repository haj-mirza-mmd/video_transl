# feat: build an AI-powered universal video translation and learning platform

## Overview

Transform the original YouTube subtitle translator into a universal, AI-powered video translation and educational platform built as a Chrome Extension using Manifest V3.

The project combines real-time subtitle extraction, context-aware AI translation, synchronized video playback, interactive language learning, persistent vocabulary management, and an integrated AI study workspace.

The extension is designed to work beyond YouTube, with support for compatible HTML5 video players, embedded video content, and MIT OpenCourseWare (MIT OCW), including Open edX-based learning environments.

The core objective is to provide accurate, context-aware translations while preserving the original subtitle structure, mathematical notation, technical terminology, and video timestamps.

---

## 1. Universal Video Player Integration

- Extend video detection beyond YouTube to compatible HTML5 video players across HTTP and HTTPS websites.
- Detect active video elements and prioritize the currently playing video when multiple players exist.
- Support standard subtitle formats, including SRT and WebVTT.
- Monitor HTML5 TextTrack objects and subtitle track changes.
- Capture YouTube `timedtext` subtitle requests through player network activity.
- Support manually uploaded, automatically generated, and available live subtitle tracks.
- Detect supported embedded players and accessible iframe-based video content.
- Add specialized integration for MIT OpenCourseWare and Open edX video environments.
- Extract accessible course metadata, transcript references, and subtitle information.
- Preserve video source URLs, timestamps, and course information for study reports.

### Subtitle Acquisition Strategy

Implement a layered subtitle acquisition pipeline:

1. Retrieve an existing subtitle track directly.
2. Inspect available subtitle and transcript resources.
3. Detect and enable automatic captions when supported.
4. Collect timestamped live cues through TextTrack or accessible player DOM interfaces.

The extension does not perform independent speech-to-text transcription when the player provides no accessible subtitle or transcript source.

---

## 2. Advanced AI-Powered Translation Engine

Introduce a dual-engine translation architecture:

**Fast Translation**
- Google Translate integration for low-latency translations.
- Translation caching and retry handling.
- Automatic subtitle grouping and translation prioritization.

**Context-Aware AI Translation**
- Use the AI provider and model selected in the extension's AI Studio.
- Translate complete subtitle documents rather than relying exclusively on isolated sentence requests.
- Preserve the original cue identifiers and timestamps.
- Provide surrounding linguistic context and course metadata.
- Maintain consistent terminology throughout an academic lecture.
- Support configurable translation quality levels.

### Whole-Document and Staged Live Translation

Implement a structured subtitle translation pipeline:

- Retrieve and normalize the complete source subtitle track.
- Save the source document locally as SRT.
- Validate cue count, identifiers, ordering, and timestamp integrity.
- Preload the first 100 subtitle cues before starting AI-powered playback.
- Split the initial window into consecutive segments only when provider context or output limits require it.
- Process subsequent 100-cue windows through a sequential background queue.
- Validate each returned segment before committing it.
- Save successfully translated segments incrementally.
- Apply completed translations to the active video without waiting for the entire course transcript.

### Advanced Response Completion Detection

Implement robust completion detection for browser-based AI providers using:

- MutationObserver-based DOM monitoring.
- Unique response completion markers.
- Final subtitle identifier validation.
- Text stability detection.
- Stop/Generating state observation.
- Conservative fallback completion checks.
- Explicit rejection of incomplete or malformed responses.

Never forward partially generated subtitle content to the translation renderer.

Implement bounded recovery and adaptive subdivision to recover incomplete segments without repeatedly retransmitting the entire document.

### Academic and Technical Translation Profiles

Add configurable translation context:

- Academic subject and domain.
- Educational platform or collection.
- Course title and identifier.
- Semester and academic year.
- Translation focus.
- Custom terminology glossary.

Example profile:

- Collection: MIT OpenCourseWare
- Domain: Mathematics, Logic and Computer Science
- Course: 6.042J Mathematics for Computer Science
- Focus: Mathematical proofs, graph theory, discrete mathematics, algorithms, definitions, and formal reasoning.

Translation instructions must preserve:

- Mathematical notation and equations.
- LaTeX expressions.
- Programming identifiers and code.
- Algorithm names and technical terminology.
- Logical operators, negation, implications, and quantifiers.
- Original semantic relationships and sentence meaning.
- Natural Persian sentence order and correct right-to-left formatting.

Maintain consistent terminology across the entire lecture through reusable translation context and custom glossaries.

---

## 3. Real-Time Subtitle Synchronization Engine

Build a timestamp-preserving subtitle rendering system.

- Maintain immutable source cue identifiers and timestamps.
- Apply validated translations to their corresponding original cues.
- Use timestamp-based cue lookup and efficient interval indexing.
- Prioritize subtitles according to the current playback position.
- Support seeking, replaying, and moving between video segments.
- Prevent overlapping or incorrectly ordered subtitle rendering.
- Persist completed translations for future playback sessions.
- Restore previously translated segments without unnecessary retransmission.

### Progressive Translation and Playback

Implement staged translation readiness:

1. Prepare and validate the initial 100-cue window.
2. Make the initial translated section available for playback.
3. Continue translating subsequent windows in the background.
4. Apply each validated translation as soon as it becomes available.
5. Detect playback approaching untranslated subtitle regions.
6. Coordinate playback with translation readiness at cue boundaries.

Use `HTMLVideoElement.requestVideoFrameCallback()` where supported, with a low-frequency heartbeat fallback for compatible players.

### Live Translation Status Overlay

Display a dedicated translation status interface over the video player.

Show:

- Overall translation progress.
- Number of translated subtitles.
- Current translation window.
- Current processing stage.
- AI request status.
- Response completion status.
- Validation and recovery status.
- Subtitle application and storage status.

Provide clear visual feedback for pending, processing, completed, and failed translation segments.

---

## 4. Personal Web AI Integration

Integrate authenticated browser-based AI services without requiring individual API keys for their web interfaces.

Supported providers:

- ChatGPT
- DeepSeek
- Gemini Web
- Claude
- Perplexity

Additionally support API-based and locally hosted models.

### Advanced Web AI Automation

Implement provider-specific conversation adapters with:

- Dynamic composer discovery.
- Semantic identification of text editors.
- Accessibility-based element discovery.
- Contenteditable and textarea support.
- Dynamic DOM monitoring.
- Controlled input injection.
- Send-button discovery and verification.
- Form submission as a controlled fallback.
- Duplicate submission prevention.
- Per-provider exclusive request queues.
- Response completion verification.
- Partial response rejection.
- Recovery from provider interface changes.

Use browser-native APIs and DOM automation, including MutationObserver, Promise-based queues, AbortController, Chrome Extension messaging, and storage APIs.

Maintain independent provider sessions and ensure that one failed provider request does not corrupt another provider's queue.

### Durable AI Job Management

- Acknowledge incoming jobs immediately through the extension Service Worker.
- Store job state, partial output, and completion metadata in `chrome.storage.local`.
- Allow the video page to consume validated AI results independently.
- Use unique job identifiers and idempotent result handling.
- Prevent concurrent submissions within the same provider tab.
- Preserve successfully completed subtitle segments after subsequent failures.

All authenticated web interactions remain inside the user's visible Chrome profile. The extension does not extract passwords, cookies, or authentication tokens.

---

## 5. Integrated AI Study Studio

Provide a dedicated AI-powered learning workspace accessible directly from the video player.

### AI Summarization

Generate structured educational summaries containing:

- Short overview.
- Detailed topic outline.
- Important concepts.
- Key takeaways.
- Technical terminology.
- Timestamp-linked references.
- Important warnings and learning notes.

### AI Question Generation

Generate educational questions based on the actual subtitle content.

Support:

- Multiple-choice questions.
- True/false questions.
- Short-answer questions.
- Difficulty classification.
- Timestamp references.
- Explanations and supporting evidence.

### Evidence-Based Validation

Every generated question must contain evidence quoted from the source transcript.

The application validates whether the cited evidence actually exists in the subtitle content and rejects unsupported questions.

An optional second verification pass can review generated questions against their source evidence.

The AI study engine must distinguish between information present in the transcript and external assumptions.

---

## 6. Interactive Language Learning System

Transform video subtitles into an interactive vocabulary-learning environment.

### Word and Phrase Analysis

- Click individual subtitle words to inspect them.
- Display translation and pronunciation.
- Identify part of speech.
- Provide definitions and synonyms.
- Show practical examples.
- Support selecting multiple words to translate complete phrases.

### Persistent Vocabulary Management

Save vocabulary together with:

- Original sentence.
- Translated sentence.
- Word or phrase.
- Video source.
- Exact playback timestamp.
- Learning status.

Highlight saved vocabulary within subtitles:

- Yellow: currently being learned.
- Green: previously learned.

### Spaced Repetition System

Implement a spaced repetition learning schedule:

1, 3, 7, 14, 30, and 60 days.

Support:

- Scheduled vocabulary reviews.
- Four-option quizzes.
- Due-card counters.
- Learning progress indicators.
- Vocabulary review and recall exercises.

### Interactive Learning Modes

- Automatic pause at the end of each sentence.
- Translation masking.
- Hiding previously saved vocabulary.
- Sentence repetition.
- Interactive subtitle vocabulary selection.

### Vocabulary Export

Support JSON, CSV, and Anki-compatible vocabulary exports.

---

## 7. Study Reports and Export System

Provide professional, reusable learning materials.

### Summary Exports
- Markdown.
- Printable HTML.
- JSON study reports.
- PDF generation through the browser's print functionality.

### Question Bank Exports
- Markdown.
- JSON.
- CSV with UTF-8 BOM for improved Excel compatibility.

### Subtitle Exports
- Original SRT.
- Translated SRT.
- Preserved subtitle identifiers.
- Original timestamps.
- Complete translated subtitle documents.

Maintain independent study data for each video and reusable AI provider sessions across different videos.

---

## 8. Intelligent Storage and Caching

Implement persistent, context-aware translation caching.

Cache identity must account for:

- Video identifier.
- Subtitle source signature.
- Cue text.
- Original timestamps.
- Source and target languages.
- Translation engine.
- AI provider and model.
- Academic translation profile.
- Custom glossary.

Never reuse a translation simply because two videos contain the same number of subtitle cues.

Use validated persistent storage and incremental commits to protect completed work from interruption or subsequent processing failures.

Invalidate or isolate cached results when relevant translation settings change.

---

## 9. Reliability, Performance and Error Recovery

Improve overall reliability through deterministic processing and defensive validation.

- Use exclusive FIFO request queues per AI provider.
- Prevent overlapping browser automation operations.
- Track unique request and subtitle identifiers.
- Detect duplicate submissions.
- Reject missing, duplicated, reordered, or incorrectly timestamped cues.
- Apply completed subtitle segments incrementally.
- Retry only failed or incomplete segments.
- Use adaptive subdivision when model output limits are reached.
- Prevent partially generated responses from entering the subtitle renderer.
- Isolate failures between translation windows.
- Cancel obsolete operations when the video or subtitle track changes.
- Preserve completed translations in persistent storage.
- Avoid unnecessary page polling and repeated DOM manipulation.

### Regression and Validation Coverage

Include automated validation for:

- SRT and WebVTT parsing.
- Subtitle cue ordering.
- Timestamp preservation.
- Large subtitle documents.
- Adaptive segment subdivision.
- AI response completion detection.
- Composer and send-control discovery.
- Exclusive request processing.
- Playback synchronization.
- Partial-result persistence.
- Cache identity and invalidation.
- Export formats.
- Manifest and JavaScript syntax validation.

---

## 10. Technology and Architecture

Build on modern browser-native technologies while minimizing third-party dependencies.

**Core Platform**
- Chrome Extension Manifest V3
- JavaScript
- HTML5 Video API
- TextTrack and WebVTT
- Chrome Storage API
- Chrome Tabs and Scripting APIs

**Asynchronous Processing**
- Promise-based task queues
- AbortController
- MutationObserver
- Chrome Runtime Messaging
- Persistent Service Worker job handoff

**Video Synchronization**
- HTMLVideoElement
- requestVideoFrameCallback()
- requestAnimationFrame()
- Timestamp-based subtitle indexing

**AI Integrations**
- Google Gemini API
- Groq API
- OpenRouter
- Gemini Nano / Chrome Prompt API
- Ollama
- LM Studio
- Authenticated browser-based AI interfaces

The extension avoids embedding external browser-automation runtimes such as Playwright, Puppeteer, or Selenium into its Content Scripts. Browser-native APIs provide the primary integration layer.

---

## 11. Privacy and Security

- Use Chrome's permission system for explicit website access.
- Keep provider authentication inside the user's existing browser session.
- Never collect passwords, authentication cookies, or session tokens.
- Avoid unnecessary third-party JavaScript dependencies.
- Scope browser automation to registered AI provider tabs.
- Validate all AI-generated subtitle structures before rendering.
- Keep video-specific study data separated.
- Clearly distinguish local processing from content sent to external AI providers.

---

## 12. Important Compatibility Boundaries

Universal video support is based on accessible player and subtitle interfaces, not unrestricted access to every streaming platform.

The extension supports accessible HTML5 players, standard subtitle tracks, and supported embedded player integrations.

Limitations include:

- DRM-protected video streams.
- Canvas-only players without accessible transcript data.
- Cross-origin frames without granted access.
- Video content without available subtitle or transcript sources.
- Provider-specific changes to third-party web interfaces.
- AI model context and output limits.
- Language limitations of local browser models.

Gemini Nano availability and language support must be checked against the actual browser Prompt API capabilities rather than assumed from browser version or API presence.

---

## Final Project Goal

Deliver a unified AI-powered video translation and learning environment that combines:

**Universal Video Compatibility + Reliable Subtitle Extraction + Academic AI Translation + Timestamp-Preserved Rendering + Live Translation Progress + Personal AI Web Sessions + Intelligent Study Tools + Interactive Vocabulary Learning + Persistent Study Reports.**

The resulting platform transforms ordinary educational videos into structured, searchable, translatable, and interactive learning resources.

The architecture prioritizes translation integrity, deterministic subtitle synchronization, recoverable processing, provider flexibility, and a privacy-conscious browser-native implementation.
