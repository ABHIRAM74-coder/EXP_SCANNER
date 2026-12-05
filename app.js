
"use strict";

// =====================================================
// 1. CONFIGURATION
// =====================================================

const API_ENDPOINT =
    "https://nf4b6fg5h7vjyw2f7vsmm2njqe0zxtmo.lambda-url.ap-southeast-2.on.aws/";

const MAX_FILE_SIZE = 3 * 1024 * 1024;

const MAX_IMAGE_DIMENSION = 2400;

const REQUEST_TIMEOUT = 240000;

const SUPPORTED_EXTENSIONS = [
    "pdf",
    "png",
    "jpg",
    "jpeg",
    "svg"
];

const ANALYTICS_STORAGE_KEY =
    "familykit_scan_analytics_v1";


// =====================================================
// 2. APPLICATION STATE
// =====================================================

let currentFile = null;

let extractedDocument = null;

let activeController = null;

let previewURL = null;

let processingTimer = null;

let requestSequence = 0;

let lastConfirmedDocument = null;

let developerAuthenticated = false;

let scanAnalyticsHistory = [];


// =====================================================
// 3. DOM REFERENCES
// =====================================================

const elements = {};

const SCREEN_IDS = [
    "uploadScreen",
    "processingScreen",
    "previewScreen",
    "reviewScreen",
    "successScreen",
    "errorScreen"
];

const ELEMENT_IDS = [
    ...SCREEN_IDS,
    "scanButton",
    "uploadButton",
    "fileInput",
    "cameraInput",
    "processingMessage",
    "cancelButton",
    "changeButton",
    "filename",
    "preview",
    "documentName",
    "fields",
    "tables",
    "warnings",
    "confirmButton",
    "newScanButton",
    "errorMessage",
    "retryButton",
    "chooseAnotherButton",

    // Developer Analytics

    "developerToggle",
    "developerLoginPanel",
    "developerLoginForm",
    "developerMobile",
    "developerPassword",
    "developerLoginButton",
    "developerLoginError",
    "developerDashboard",
    "developerLogout",
    "analyticsRefresh",
    "analyticsClear",
    "analyticsTableBody",
    "analyticsTotalScans",
    "analyticsSuccessScans",
    "analyticsFailedScans",
    "analyticsInputTokens",
    "analyticsOutputTokens",
    "analyticsTotalTokens",
    "analyticsAverageTime"
];


// =====================================================
// 4. INITIALIZE APPLICATION
// =====================================================

function initializeApplication() {

    ELEMENT_IDS.forEach(id => {

        elements[id] =
            document.getElementById(id);

    });

    bindEvents();

    initializeDeveloperAnalytics();

    showScreen("uploadScreen");

    console.info(
        "FamilyKit Scanner initialized"
    );

    console.info(
        "Connection mode: Lambda Function URL"
    );

    console.info(
        "Request timeout:",
        REQUEST_TIMEOUT / 1000,
        "seconds"
    );

}


// =====================================================
// 5. EVENT HANDLERS
// =====================================================

function bindEvents() {

    elements.uploadButton?.addEventListener(
        "click",
        () => elements.fileInput?.click()
    );

    elements.scanButton?.addEventListener(
        "click",
        () => {

            if (elements.cameraInput) {

                elements.cameraInput.click();

            } else {

                elements.fileInput?.click();

            }

        }
    );

    elements.fileInput?.addEventListener(
        "change",
        handleFileSelection
    );

    elements.cameraInput?.addEventListener(
        "change",
        handleFileSelection
    );

    elements.cancelButton?.addEventListener(
        "click",
        cancelProcessing
    );

    elements.changeButton?.addEventListener(
        "click",
        resetApplication
    );

    elements.confirmButton?.addEventListener(
        "click",
        confirmDocument
    );

    elements.newScanButton?.addEventListener(
        "click",
        resetApplication
    );

    elements.retryButton?.addEventListener(
        "click",
        retryProcessing
    );

    elements.chooseAnotherButton?.addEventListener(
        "click",
        resetApplication
    );

    window.addEventListener(
        "pagehide",
        () => {

            activeController?.abort();

            releasePreviewURL();

            stopProcessingTimer();

        }
    );

}


// =====================================================
// 6. SCREEN MANAGEMENT
// =====================================================

function showScreen(...screenIds) {

    SCREEN_IDS.forEach(id => {

        const element = elements[id];

        if (!element) return;

        const visible =
            screenIds.includes(id);

        element.hidden = !visible;

        element.classList.toggle(
            "hidden",
            !visible
        );

        element.style.display =
            visible ? "" : "none";

    });

    window.scrollTo({
        top: 0,
        behavior: "auto"
    });

}


// =====================================================
// 7. FILE SELECTION
// =====================================================

async function handleFileSelection(event) {

    const file = event.target.files?.[0];

    event.target.value = "";

    if (!file) return;

    cancelActiveRequest();

    const sequence = ++requestSequence;

    currentFile = null;

    extractedDocument = null;

    try {

        showScreen("processingScreen");

        setProcessingMessage(
            "Preparing your document..."
        );

        const preparedFile =
            await prepareFile(file);

        if (sequence !== requestSequence) {

            return;

        }

        currentFile = preparedFile;

        await processDocument();

    } catch (error) {

        if (sequence !== requestSequence) {

            return;

        }

        showError(
            error.message ||
            "Unable to prepare your document."
        );

    }

}


// =====================================================
// 8. FILE EXTENSION AND MIME TYPE
// =====================================================

function getFileExtension(filename) {

    return filename
        .split(".")
        .pop()
        .toLowerCase();

}


function getMimeType(extension) {

    const mimeTypes = {

        pdf: "application/pdf",

        png: "image/png",

        jpg: "image/jpeg",

        jpeg: "image/jpeg",

        svg: "image/svg+xml"

    };

    return mimeTypes[extension] || "";

}


// =====================================================
// 9. PREPARE DOCUMENT
// =====================================================

async function prepareFile(file) {

    const extension =
        getFileExtension(file.name);

    if (
        !SUPPORTED_EXTENSIONS.includes(
            extension
        )
    ) {

        throw new Error(
            "Unsupported file format. " +
            "Upload PDF, PNG, JPG, JPEG or SVG."
        );

    }

    if (file.size === 0) {

        throw new Error(
            "The selected document is empty."
        );

    }

    if (file.size > MAX_FILE_SIZE) {

        throw new Error(
            "The document exceeds the 3 MB limit."
        );

    }

    const mimeType =
        getMimeType(extension);

    if (extension === "svg") {

        const converted =
            await convertSVGToPNG(file);

        return {

            name: file.name,

            mimeType: "image/png",

            blob: converted,

            size: converted.size

        };

    }

    await validateFileSignature(
        file,
        mimeType
    );

    if (mimeType.startsWith("image/")) {

        const optimized =
            await optimizeImage(
                file,
                mimeType
            );

        return {

            name: file.name,

            mimeType: optimized.type,

            blob: optimized,

            size: optimized.size

        };

    }

    // Preserve the entire PDF.

    return {

        name: file.name,

        mimeType: "application/pdf",

        blob: file,

        size: file.size

    };

}


// =====================================================
// 10. FILE SIGNATURE VALIDATION
// =====================================================

async function validateFileSignature(
    file,
    mimeType
) {

    const buffer =
        await file.slice(0, 16).arrayBuffer();

    const bytes = new Uint8Array(buffer);

    const signatures = {

        "application/pdf": [
            0x25, 0x50, 0x44, 0x46, 0x2D
        ],

        "image/png": [
            0x89, 0x50, 0x4E, 0x47,
            0x0D, 0x0A, 0x1A, 0x0A
        ],

        "image/jpeg": [
            0xFF, 0xD8, 0xFF
        ]

    };

    const signature =
        signatures[mimeType];

    if (!signature) {

        throw new Error(
            "Unsupported document format."
        );

    }

    const valid = signature.every(

        (value, index) =>
            bytes[index] === value

    );

    if (!valid) {

        throw new Error(
            "The file content does not match " +
            "its document format."
        );

    }

}


// =====================================================
// 11. IMAGE LOADING
// =====================================================

function loadImage(blob) {

    return new Promise(

        (resolve, reject) => {

            const url =
                URL.createObjectURL(blob);

            const image = new Image();

            image.onload = () => {

                URL.revokeObjectURL(url);

                resolve(image);

            };

            image.onerror = () => {

                URL.revokeObjectURL(url);

                reject(
                    new Error(
                        "Unable to read the image."
                    )
                );

            };

            image.src = url;

        }

    );

}


// =====================================================
// 12. IMAGE OPTIMIZATION
// =====================================================

async function optimizeImage(
    file,
    mimeType
) {

    const image = await loadImage(file);

    const originalWidth =
        image.naturalWidth;

    const originalHeight =
        image.naturalHeight;

    if (
        !originalWidth ||
        !originalHeight
    ) {

        throw new Error(
            "Invalid image dimensions."
        );

    }

    if (
        originalWidth <= MAX_IMAGE_DIMENSION &&
        originalHeight <= MAX_IMAGE_DIMENSION
    ) {

        return new Blob(
            [file],
            { type: mimeType }
        );

    }

    const scale = Math.min(

        1,

        MAX_IMAGE_DIMENSION /
        originalWidth,

        MAX_IMAGE_DIMENSION /
        originalHeight

    );

    const canvas =
        document.createElement("canvas");

    canvas.width = Math.max(
        1,
        Math.round(originalWidth * scale)
    );

    canvas.height = Math.max(
        1,
        Math.round(originalHeight * scale)
    );

    const context =
        canvas.getContext("2d");

    if (!context) {

        throw new Error(
            "Image processing is unavailable."
        );

    }

    if (mimeType === "image/jpeg") {

        context.fillStyle = "#ffffff";

        context.fillRect(
            0,
            0,
            canvas.width,
            canvas.height
        );

    }

    context.drawImage(
        image,
        0,
        0,
        canvas.width,
        canvas.height
    );

    let optimized = await canvasToBlob(
        canvas,
        mimeType,
        0.92
    );

    if (optimized.size > MAX_FILE_SIZE) {

        context.fillStyle = "#ffffff";

        context.globalCompositeOperation =
            "destination-over";

        context.fillRect(
            0,
            0,
            canvas.width,
            canvas.height
        );

        optimized = await canvasToBlob(
            canvas,
            "image/jpeg",
            0.85
        );

    }

    if (optimized.size > MAX_FILE_SIZE) {

        throw new Error(
            "The optimized image exceeds 3 MB."
        );

    }

    return optimized;

}


function canvasToBlob(
    canvas,
    mimeType,
    quality
) {

    return new Promise(

        (resolve, reject) => {

            canvas.toBlob(

                blob => {

                    if (!blob) {

                        reject(
                            new Error(
                                "Image conversion failed."
                            )
                        );

                        return;

                    }

                    resolve(blob);

                },

                mimeType,

                quality

            );

        }

    );

}


// =====================================================
// 13. SVG VALIDATION AND CONVERSION
// =====================================================

async function convertSVGToPNG(file) {

    const svgText = await file.text();

    if (
        /<!DOCTYPE|<!ENTITY/i.test(svgText)
    ) {

        throw new Error(
            "Unsupported SVG content."
        );

    }

    const parser = new DOMParser();

    const svgDocument =
        parser.parseFromString(
            svgText,
            "image/svg+xml"
        );

    if (
        svgDocument.querySelector(
            "parsererror"
        )
    ) {

        throw new Error(
            "Invalid SVG document."
        );

    }

    const root =
        svgDocument.documentElement;

    const SVG_NAMESPACE =
        "http://www.w3.org/2000/svg";

    if (
        root.localName !== "svg" ||
        root.namespaceURI !== SVG_NAMESPACE
    ) {

        throw new Error(
            "Invalid SVG document."
        );

    }

    const allowedElements = new Set([

        "svg",
        "g",
        "path",
        "rect",
        "circle",
        "ellipse",
        "line",
        "polyline",
        "polygon",
        "text",
        "tspan",
        "defs",
        "linearGradient",
        "radialGradient",
        "stop",
        "clipPath",
        "mask",
        "title",
        "desc"

    ]);

    const allowedAttributes = new Set([

        "xmlns",
        "id",
        "width",
        "height",
        "viewBox",
        "preserveAspectRatio",
        "x",
        "y",
        "x1",
        "x2",
        "y1",
        "y2",
        "cx",
        "cy",
        "r",
        "rx",
        "ry",
        "fx",
        "fy",
        "d",
        "points",
        "fill",
        "fill-opacity",
        "fill-rule",
        "stroke",
        "stroke-width",
        "stroke-opacity",
        "stroke-linecap",
        "stroke-linejoin",
        "stroke-dasharray",
        "opacity",
        "transform",
        "font-size",
        "font-family",
        "font-weight",
        "font-style",
        "text-anchor",
        "dominant-baseline",
        "offset",
        "stop-color",
        "stop-opacity",
        "gradientUnits",
        "gradientTransform",
        "clip-path",
        "clip-rule",
        "mask",
        "dx",
        "dy"

    ]);

    const allElements = [

        root,

        ...root.querySelectorAll("*")

    ];

    for (const node of allElements) {

        if (
            node.namespaceURI !==
                SVG_NAMESPACE ||
            !allowedElements.has(
                node.localName
            )
        ) {

            throw new Error(
                "SVG contains unsupported elements."
            );

        }

        for (
            const attribute
            of Array.from(node.attributes)
        ) {

            if (
                !allowedAttributes.has(
                    attribute.name
                )
            ) {

                throw new Error(
                    "SVG contains unsupported attributes."
                );

            }

            const value =
                attribute.value.trim();

            if (
                /url\s*\(/i.test(value) &&
                !/^url\(\s*#[\w.-]+\s*\)$/i.test(value)
            ) {

                throw new Error(
                    "External SVG resources are not allowed."
                );

            }

            if (
                /javascript:|data:|https?:/i.test(
                    value
                ) &&
                attribute.name !== "xmlns"
            ) {

                throw new Error(
                    "External SVG resources are not allowed."
                );

            }

        }

    }

    const serialized =
        new XMLSerializer()
            .serializeToString(root);

    const safeBlob = new Blob(
        [serialized],
        { type: "image/svg+xml" }
    );

    const image =
        await loadImage(safeBlob);

    const width =
        image.naturalWidth || 1000;

    const height =
        image.naturalHeight || 1000;

    const scale = Math.min(

        1,

        MAX_IMAGE_DIMENSION / width,

        MAX_IMAGE_DIMENSION / height

    );

    const canvas =
        document.createElement("canvas");

    canvas.width = Math.max(
        1,
        Math.round(width * scale)
    );

    canvas.height = Math.max(
        1,
        Math.round(height * scale)
    );

    const context =
        canvas.getContext("2d");

    if (!context) {

        throw new Error(
            "SVG conversion is unavailable."
        );

    }

    context.fillStyle = "#ffffff";

    context.fillRect(
        0,
        0,
        canvas.width,
        canvas.height
    );

    context.drawImage(
        image,
        0,
        0,
        canvas.width,
        canvas.height
    );

    const png = await canvasToBlob(
        canvas,
        "image/png"
    );

    if (png.size > MAX_FILE_SIZE) {

        throw new Error(
            "The converted SVG exceeds 3 MB."
        );

    }

    return png;

}


// =====================================================
// 14. CONVERT DOCUMENT TO BASE64
// =====================================================

function blobToBase64(blob) {

    return new Promise(

        (resolve, reject) => {

            const reader =
                new FileReader();

            reader.onload = () => {

                const result =
                    String(reader.result);

                const commaIndex =
                    result.indexOf(",");

                if (commaIndex === -1) {

                    reject(
                        new Error(
                            "Document encoding failed."
                        )
                    );

                    return;

                }

                resolve(
                    result.slice(commaIndex + 1)
                );

            };

            reader.onerror = () => {

                reject(
                    new Error(
                        "Unable to read the document."
                    )
                );

            };

            reader.readAsDataURL(blob);

        }

    );

}


// =====================================================
// 15. PROCESS DOCUMENT
// =====================================================

async function processDocument() {

    if (!currentFile) {

        showError(
            "Please select a document first."
        );

        return;

    }

    cancelActiveRequest();

    const sequence = ++requestSequence;

    const file = currentFile;

    extractedDocument = null;

    showScreen("processingScreen");

    startProcessingTimer();

    const controller =
        new AbortController();

    activeController = controller;

    let timedOut = false;

    const timeoutId = setTimeout(

        () => {

            timedOut = true;

            controller.abort();

        },

        REQUEST_TIMEOUT

    );

    const startedAt =
        performance.now();

    try {

        const base64Data =
            await blobToBase64(file.blob);

        if (
            sequence !== requestSequence
        ) {

            return;

        }

        console.info(
            "Document processing started",
            {
                mimeType: file.mimeType,
                sizeBytes: file.size
            }
        );

        const response = await fetch(

            API_ENDPOINT,

            {

                method: "POST",

                mode: "cors",

                credentials: "omit",

                headers: {

                    "Content-Type":
                        "application/json"

                },

                body: JSON.stringify({

                    action: "extract",

                    mimeType: file.mimeType,

                    data: base64Data

                }),

                signal: controller.signal

            }

        );

        const responseText =
            await response.text();

        let result;

        try {

            result = JSON.parse(
                responseText
            );

        } catch {

            if (!response.ok) {

                throw new Error(
                    getHTTPErrorMessage(
                        response.status
                    )
                );

            }

            throw new Error(
                "The server returned an invalid response."
            );

        }

        // =========================================
        // CAPTURE SCAN ANALYTICS
        // =========================================
        //
        // Capture analytics before checking
        // the HTTP response status.
        //
        // Failed extractions may also consume tokens.

        if (result?.analytics) {

            try {

                recordScanAnalytics(
                    result.analytics
                );

            } catch {

                console.warn(
                    "Unable to record scan analytics."
                );

            }

        }

        if (
            sequence !== requestSequence
        ) {

            return;

        }

        console.info(
            "Server response status:",
            response.status
        );

        if (!response.ok) {

            console.error(
                "Document processing failed",
                {

                    status: response.status,

                    stage:
                        typeof result?.stage === "string"
                            ? result.stage
                            : "UNKNOWN"

                }
            );

            throw new Error(
                getHTTPErrorMessage(
                    response.status,
                    result
                )
            );

        }

        validateExtractionResponse(result);

        extractedDocument = result;

        console.info(
            "Document processing completed",
            {

                durationSeconds:
                    Math.round(
                        (
                            performance.now() -
                            startedAt
                        ) / 100
                    ) / 10,

                fieldCount:
                    result.fields.length,

                tableCount:
                    result.tables.length

            }
        );

        renderDocumentPreview();

        renderReviewScreen();

    } catch (error) {

        if (
            sequence !== requestSequence
        ) {

            return;

        }

        if (timedOut) {

            showError(
                "Document processing exceeded " +
                "four minutes. Try a smaller document."
            );

        } else if (
            error.name === "AbortError"
        ) {

            showScreen("uploadScreen");

        } else if (
            error instanceof TypeError
        ) {

            showError(
                "Unable to connect to the document " +
                "processing service. Check your " +
                "internet connection and server settings."
            );

        } else {

            showError(
                error.message ||
                "Unable to process your document."
            );

        }

    } finally {

        clearTimeout(timeoutId);

        if (
            sequence === requestSequence
        ) {

            stopProcessingTimer();

            activeController = null;

        }

    }

}


// =====================================================
// 16. HTTP ERROR HANDLING
// =====================================================

function getHTTPErrorMessage(
    status,
    result = {}
) {

    switch (status) {

        case 400:

            return (
                result?.error ||
                "Invalid or unsupported document."
            );

        case 401:
        case 403:

            return (
                "Access to the document processing " +
                "service was denied."
            );

        case 413:

            return (
                "The document is too large. " +
                "Upload a file not exceeding 3 MB."
            );

        case 422:

            return (
                "No usable information was found " +
                "in the document."
            );

        case 429:

            return (
                "The processing service is busy. " +
                "Please try again shortly."
            );

        case 500:

            return (
                "An internal server error occurred."
            );

        case 502:

            if (
                result?.stage ===
                "BEDROCK_EXTRACTION"
            ) {

                return (
                    "AI document extraction failed. " +
                    "Please retry."
                );

            }

            if (
                result?.stage ===
                "DOCUMENT_FILTERING"
            ) {

                return (
                    "Document filtering failed. " +
                    "Please retry."
                );

            }

            return (
                "Document processing failed. " +
                "Please retry."
            );

        case 503:

            return (
                "The document processing service " +
                "is temporarily unavailable. " +
                "Please try again."
            );

        case 504:

            return (
                "The server exceeded its processing " +
                "time limit. Try a smaller document."
            );

        default:

            return (
                "Unable to process your document. " +
                "HTTP status: " + status
            );

    }

}


// =====================================================
// 17. VALIDATE BACKEND RESPONSE
// =====================================================

function validateExtractionResponse(result) {

    if (
        !result ||
        typeof result !== "object" ||
        Array.isArray(result)
    ) {

        throw new Error(
            "Invalid document response."
        );

    }

    if (
        typeof result.documentName !== "string" ||
        !result.documentName.trim() ||
        typeof result.documentType !== "string" ||
        !result.documentType.trim()
    ) {

        throw new Error(
            "Invalid document metadata."
        );

    }

    if (
        !Array.isArray(result.fields) ||
        !Array.isArray(result.tables)
    ) {

        throw new Error(
            "Invalid extracted document structure."
        );

    }

    const usedKeys = new Set();

    const blockedKeys = new Set([

        "__proto__",

        "prototype",

        "constructor"

    ]);

    for (const field of result.fields) {

        if (
            !field ||
            typeof field.key !== "string" ||
            !/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/
                .test(field.key) ||
            blockedKeys.has(field.key) ||
            typeof field.label !== "string" ||
            typeof field.value !== "string" ||
            usedKeys.has(field.key)
        ) {

            throw new Error(
                "Invalid extracted field."
            );

        }

        usedKeys.add(field.key);

    }

    for (const table of result.tables) {

        if (
            !table ||
            typeof table.title !== "string" ||
            !Array.isArray(table.columns) ||
            !Array.isArray(table.rows) ||
            table.columns.length === 0
        ) {

            throw new Error(
                "Invalid extracted table."
            );

        }

        if (
            !table.columns.every(
                column =>
                    typeof column === "string"
            )
        ) {

            throw new Error(
                "Invalid table columns."
            );

        }

        for (const row of table.rows) {

            if (
                !Array.isArray(row) ||
                row.length !==
                    table.columns.length ||
                !row.every(
                    cell =>
                        typeof cell === "string"
                )
            ) {

                throw new Error(
                    "Invalid table row."
                );

            }

        }

    }

    if (
        result.fields.length === 0 &&
        result.tables.length === 0
    ) {

        throw new Error(
            "No usable document information was found."
        );

    }

}


// =====================================================
// 18. PROCESSING TIMER
// =====================================================

function startProcessingTimer() {

    stopProcessingTimer();

    const startedAt = Date.now();

    setProcessingMessage(
        "Uploading and analyzing your document..."
    );

    processingTimer = setInterval(

        () => {

            const seconds = Math.floor(
                (Date.now() - startedAt) / 1000
            );

            let message;

            if (seconds < 10) {

                message =
                    "Preparing and uploading your document...";

            } else if (seconds < 30) {

                message =
                    "Waiting for AI document analysis...";

            } else if (seconds < 60) {

                message =
                    "Processing your document. " +
                    "Multi-page files may take longer...";

            } else if (seconds < 120) {

                message =
                    "Still processing your document...";

            } else {

                message =
                    "Waiting for the server to complete processing...";

            }

            const minutes =
                Math.floor(seconds / 60);

            const remainingSeconds =
                String(seconds % 60)
                    .padStart(2, "0");

            setProcessingMessage(

                message +

                " (" +

                minutes +

                ":" +

                remainingSeconds +

                ")"

            );

        },

        1000

    );

}


function stopProcessingTimer() {

    if (processingTimer !== null) {

        clearInterval(processingTimer);

        processingTimer = null;

    }

}


function setProcessingMessage(message) {

    if (elements.processingMessage) {

        elements.processingMessage.textContent =
            message;

    }

}


// =====================================================
// 19. DOCUMENT PREVIEW
// =====================================================

function renderDocumentPreview() {

    releasePreviewURL();

    if (!currentFile) return;

    if (elements.filename) {

        elements.filename.textContent =
            currentFile.name;

    }

    if (!elements.preview) return;

    elements.preview.replaceChildren();

    previewURL =
        URL.createObjectURL(
            currentFile.blob
        );

    if (
        currentFile.mimeType ===
        "application/pdf"
    ) {

        const pdf =
            document.createElement("iframe");

        pdf.src = previewURL;

        pdf.title = "Document preview";

        pdf.width = "100%";

        pdf.height = "500";

        pdf.style.border = "0";

        pdf.setAttribute(
            "referrerpolicy",
            "no-referrer"
        );

        elements.preview.appendChild(pdf);

    } else {

        const image =
            document.createElement("img");

        image.src = previewURL;

        image.alt = "Document preview";

        image.style.maxWidth = "100%";

        image.style.height = "auto";

        elements.preview.appendChild(image);

    }

}


function releasePreviewURL() {

    if (previewURL) {

        URL.revokeObjectURL(previewURL);

        previewURL = null;

    }

}


// =====================================================
// 20. REVIEW SCREEN
// =====================================================

function renderReviewScreen() {

    if (!extractedDocument) return;

    if (elements.documentName) {

        elements.documentName.textContent =
            extractedDocument.documentName;

    }

    renderDynamicFields(
        extractedDocument.fields
    );

    renderDynamicTables(
        extractedDocument.tables
    );

    renderWarnings(
        extractedDocument.warnings
    );

    showScreen(
        "previewScreen",
        "reviewScreen"
    );

}


// =====================================================
// 21. RENDER DYNAMIC FIELDS
// =====================================================

function renderDynamicFields(fields) {

    if (!elements.fields) return;

    elements.fields.replaceChildren();

    fields.forEach(

        (field, index) => {

            const wrapper =
                document.createElement("div");

            wrapper.className =
                "field-group field-card";

            const label =
                document.createElement("label");

            const inputId =
                "extracted-field-" + index;

            label.htmlFor = inputId;

            label.textContent =
                field.label;

            const input =
                document.createElement(

                    field.value.length > 100 ||
                    field.value.includes("\n")

                        ? "textarea"

                        : "input"

                );

            input.id = inputId;

            input.className =
                "field-input";

            if (
                input.tagName === "INPUT"
            ) {

                input.type = "text";

            } else {

                input.rows = 3;

            }

            input.value = field.value;

            input.autocomplete = "off";

            input.spellcheck = false;

            input.dataset.fieldKey =
                field.key;

            input.addEventListener(

                "input",

                () => {

                    field.value = input.value;

                }

            );

            wrapper.appendChild(label);

            wrapper.appendChild(input);

            if (
                typeof field.warning === "string" &&
                field.warning.trim()
            ) {

                const warning =
                    document.createElement("small");

                warning.className =
                    "field-warning";

                warning.textContent =
                    field.warning;

                wrapper.appendChild(warning);

            }

            if (
                Number.isInteger(field.page) &&
                field.page > 0
            ) {

                const page =
                    document.createElement("small");

                page.className =
                    "field-page";

                page.textContent =
                    "Page " + field.page;

                wrapper.appendChild(page);

            }

            elements.fields.appendChild(
                wrapper
            );

        }

    );

}


// =====================================================
// 22. RENDER DYNAMIC TABLES
// =====================================================

function renderDynamicTables(tables) {

    if (!elements.tables) return;

    elements.tables.replaceChildren();

    elements.tables.hidden =
        tables.length === 0;

    tables.forEach(

        (table, tableIndex) => {

            const wrapper =
                document.createElement("section");

            wrapper.className =
                "table-card";

            const title =
                document.createElement("h3");

            title.textContent =
                table.title;

            wrapper.appendChild(title);

            const scrollContainer =
                document.createElement("div");

            scrollContainer.className =
                "table-scroll";

            scrollContainer.style.overflowX =
                "auto";

            const htmlTable =
                document.createElement("table");

            htmlTable.className =
                "extracted-table";

            const thead =
                document.createElement("thead");

            const headerRow =
                document.createElement("tr");

            table.columns.forEach(

                column => {

                    const th =
                        document.createElement("th");

                    th.scope = "col";

                    th.textContent = column;

                    headerRow.appendChild(th);

                }

            );

            thead.appendChild(headerRow);

            htmlTable.appendChild(thead);

            const tbody =
                document.createElement("tbody");

            table.rows.forEach(

                (row, rowIndex) => {

                    const tr =
                        document.createElement("tr");

                    row.forEach(

                        (value, columnIndex) => {

                            const td =
                                document.createElement(
                                    "td"
                                );

                            const input =
                                document.createElement(
                                    "input"
                                );

                            input.type = "text";

                            input.value = value;

                            input.className =
                                "table-input";

                            input.autocomplete = "off";

                            input.spellcheck = false;

                            input.setAttribute(

                                "aria-label",

                                table.columns[columnIndex] +

                                ", row " +

                                (rowIndex + 1)

                            );

                            input.dataset.tableIndex =
                                String(tableIndex);

                            input.addEventListener(

                                "input",

                                () => {

                                    table.rows
                                        [rowIndex]
                                        [columnIndex] =
                                            input.value;

                                }

                            );

                            td.appendChild(input);

                            tr.appendChild(td);

                        }

                    );

                    tbody.appendChild(tr);

                }

            );

            htmlTable.appendChild(tbody);

            scrollContainer.appendChild(
                htmlTable
            );

            wrapper.appendChild(
                scrollContainer
            );

            elements.tables.appendChild(
                wrapper
            );

        }

    );

}


// =====================================================
// 23. RENDER WARNINGS
// =====================================================

function renderWarnings(warnings) {

    if (!elements.warnings) return;

    elements.warnings.replaceChildren();

    const validWarnings =
        Array.isArray(warnings)

            ? warnings.filter(

                warning =>

                    typeof warning === "string" &&
                    warning.trim()

            )

            : [];

    elements.warnings.hidden =
        validWarnings.length === 0;

    validWarnings.forEach(

        warning => {

            const item =
                document.createElement("p");

            item.className =
                "document-warning";

            item.textContent = warning;

            elements.warnings.appendChild(
                item
            );

        }

    );

}


// =====================================================
// 24. CONFIRM EXTRACTED DOCUMENT
// =====================================================

function confirmDocument() {

    if (!extractedDocument) {

        showError(
            "No document information is available."
        );

        return;

    }

    const fieldDetails =
        extractedDocument.fields.map(

            field => ({

                key: field.key,

                semanticKey:
                    field.semanticKey ||
                    field.key,

                label: field.label,

                value: field.value,

                sourceId:
                    field.sourceId || null,

                page:
                    field.page || null

            })

        );

    const fields = Object.fromEntries(

        fieldDetails.map(

            field => [

                field.key,

                field.value

            ]

        )

    );

    const confirmedDocument = {

        documentType:
            extractedDocument.documentType,

        documentName:
            extractedDocument.documentName,

        fields,

        fieldDetails,

        tables: JSON.parse(
            JSON.stringify(
                extractedDocument.tables
            )
        ),

        confirmedAt:
            new Date().toISOString()

    };

    lastConfirmedDocument =
        confirmedDocument;

    document.dispatchEvent(

        new CustomEvent(

            "familykit:documentConfirmed",

            {

                detail: confirmedDocument

            }

        )

    );

    console.info(
        "Document information confirmed",
        {

            fieldCount:
                fieldDetails.length,

            tableCount:
                confirmedDocument.tables.length

        }
    );

    releasePreviewURL();

    showScreen("successScreen");

}


// =====================================================
// 25. CANCEL ACTIVE REQUEST
// =====================================================

function cancelActiveRequest() {

    if (activeController) {

        activeController.abort();

        activeController = null;

    }

    stopProcessingTimer();

}


function cancelProcessing() {

    ++requestSequence;

    cancelActiveRequest();

    resetApplication();

}


// =====================================================
// 26. RETRY DOCUMENT
// =====================================================

function retryProcessing() {

    if (!currentFile) {

        resetApplication();

        return;

    }

    processDocument();

}


// =====================================================
// 27. ERROR SCREEN
// =====================================================

function showError(message) {

    stopProcessingTimer();

    if (elements.errorMessage) {

        elements.errorMessage.textContent =
            message;

    }

    if (elements.retryButton) {

        elements.retryButton.hidden =
            !currentFile;

    }

    showScreen("errorScreen");

}


// =====================================================
// 28. RESET APPLICATION
// =====================================================

function resetApplication() {

    ++requestSequence;

    cancelActiveRequest();

    releasePreviewURL();

    currentFile = null;

    extractedDocument = null;

    lastConfirmedDocument = null;

    if (elements.fileInput) {

        elements.fileInput.value = "";

    }

    if (elements.cameraInput) {

        elements.cameraInput.value = "";

    }

    [

        "fields",

        "tables",

        "warnings",

        "preview"

    ].forEach(

        id => {

            elements[id]?.replaceChildren();

        }

    );

    if (elements.filename) {

        elements.filename.textContent = "";

    }

    if (elements.documentName) {

        elements.documentName.textContent = "";

    }

    if (elements.errorMessage) {

        elements.errorMessage.textContent = "";

    }

    // Do not clear developer analytics.
    // Preserve scan history for this session.

    showScreen("uploadScreen");

}


// =====================================================
// 29. INITIALIZE DEVELOPER ANALYTICS
// =====================================================

function initializeDeveloperAnalytics() {

    loadScanAnalytics();

    elements.developerToggle?.addEventListener(

        "click",

        toggleDeveloperPanel

    );

    elements.developerLoginForm?.addEventListener(

        "submit",

        authenticateDeveloper

    );

    elements.developerLogout?.addEventListener(

        "click",

        logoutDeveloper

    );

    elements.analyticsRefresh?.addEventListener(

        "click",

        renderAnalyticsDashboard

    );

    elements.analyticsClear?.addEventListener(

        "click",

        clearAnalyticsHistory

    );

    developerAuthenticated = false;

    if (elements.developerLoginPanel) {

        elements.developerLoginPanel.hidden = true;

    }

    if (elements.developerDashboard) {

        elements.developerDashboard.hidden = true;

    }

}


// =====================================================
// 30. TOGGLE DEVELOPER PANEL
// =====================================================

function toggleDeveloperPanel() {

    if (
        !elements.developerLoginPanel ||
        !elements.developerDashboard
    ) {

        return;

    }

    if (developerAuthenticated) {

        elements.developerLoginPanel.hidden = true;

        elements.developerDashboard.hidden =
            !elements.developerDashboard.hidden;

        if (!elements.developerDashboard.hidden) {

            renderAnalyticsDashboard();

        }

    } else {

        elements.developerDashboard.hidden = true;

        elements.developerLoginPanel.hidden =
            !elements.developerLoginPanel.hidden;

        if (!elements.developerLoginPanel.hidden) {

            elements.developerMobile?.focus();

        }

    }

}


// =====================================================
// 31. AUTHENTICATE DEVELOPER
// =====================================================

async function authenticateDeveloper(event) {

    event.preventDefault();

    const mobile =
        elements.developerMobile.value.trim();

    const password =
        elements.developerPassword.value;

    elements.developerLoginError.textContent = "";

    if (!/^\d{10}$/.test(mobile)) {

        elements.developerLoginError.textContent =
            "Enter a valid 10-digit mobile number.";

        return;

    }

    if (!password) {

        elements.developerLoginError.textContent =
            "Enter your password.";

        return;

    }

    elements.developerLoginButton.disabled = true;

    elements.developerLoginButton.textContent =
        "Verifying...";

    const controller =
        new AbortController();

    const timeoutId = setTimeout(

        () => controller.abort(),

        20000

    );

    try {

        // Credentials are validated by Lambda 1.
        // No credentials are hardcoded in JavaScript.

        const response = await fetch(

            API_ENDPOINT,

            {

                method: "POST",

                mode: "cors",

                credentials: "omit",

                headers: {

                    "Content-Type":
                        "application/json"

                },

                body: JSON.stringify({

                    action: "developerLogin",

                    mobile,

                    password

                }),

                signal: controller.signal

            }

        );

        const result = await response.json();

        if (
            response.status === 401 ||
            response.status === 403
        ) {

            throw new Error(
                "Invalid mobile number or password."
            );

        }

        if (!response.ok) {

            throw new Error(
                "Developer login service is unavailable."
            );

        }

        if (result.authenticated !== true) {

            throw new Error(
                "Developer authentication failed."
            );

        }

        developerAuthenticated = true;

        elements.developerLoginPanel.hidden = true;

        elements.developerDashboard.hidden = false;

        renderAnalyticsDashboard();

    } catch (error) {

        developerAuthenticated = false;

        elements.developerDashboard.hidden = true;

        elements.developerLoginError.textContent =

            error.name === "AbortError"

                ? "Login request timed out."

                : error.message ||
                  "Unable to verify credentials.";

    } finally {

        clearTimeout(timeoutId);

        elements.developerPassword.value = "";

        elements.developerLoginButton.disabled = false;

        elements.developerLoginButton.textContent =
            "Login";

    }

}


// =====================================================
// 32. DEVELOPER LOGOUT
// =====================================================

function logoutDeveloper() {

    developerAuthenticated = false;

    elements.developerDashboard.hidden = true;

    elements.developerLoginPanel.hidden = true;

    elements.developerMobile.value = "";

    elements.developerPassword.value = "";

    elements.developerLoginError.textContent = "";

    elements.analyticsTableBody.replaceChildren();

    [

        "analyticsTotalScans",

        "analyticsSuccessScans",

        "analyticsFailedScans",

        "analyticsInputTokens",

        "analyticsOutputTokens",

        "analyticsTotalTokens",

        "analyticsAverageTime"

    ].forEach(

        id => {

            if (elements[id]) {

                elements[id].textContent = "—";

            }

        }

    );

}


// =====================================================
// 33. ANALYTICS VALIDATION
// =====================================================

function validAnalyticsNumber(value) {

    return (

        typeof value === "number" &&

        Number.isFinite(value) &&

        value >= 0

    ) ? value : null;

}


function validAnalyticsText(
    value,
    fallback = "N/A"
) {

    return (

        typeof value === "string" &&

        value.trim()

    ) ? value.slice(0, 256) : fallback;

}


function normalizeAnalytics(analytics) {

    if (
        !analytics ||
        typeof analytics !== "object" ||
        typeof analytics.scanId !== "string" ||
        !analytics.scanId.trim()
    ) {

        return null;

    }

    return {

        scanId:
            validAnalyticsText(
                analytics.scanId
            ),

        timestamp:
            validAnalyticsText(
                analytics.timestamp
            ),

        modelName:
            validAnalyticsText(
                analytics.modelName
            ),

        bedrockRegion:
            validAnalyticsText(
                analytics.bedrockRegion
            ),

        documentType:
            validAnalyticsText(
                analytics.documentType,
                "unknown"
            ),

        mimeType:
            validAnalyticsText(
                analytics.mimeType
            ),

        fileSizeBytes:
            validAnalyticsNumber(
                analytics.fileSizeBytes
            ),

        inputTokens:
            validAnalyticsNumber(
                analytics.inputTokens
            ),

        outputTokens:
            validAnalyticsNumber(
                analytics.outputTokens
            ),

        totalTokens:
            validAnalyticsNumber(
                analytics.totalTokens
            ),

        cacheReadInputTokens:
            validAnalyticsNumber(
                analytics.cacheReadInputTokens
            ),

        cacheWriteInputTokens:
            validAnalyticsNumber(
                analytics.cacheWriteInputTokens
            ),

        maxOutputTokens:
            validAnalyticsNumber(
                analytics.maxOutputTokens
            ),

        aiCalls:
            validAnalyticsNumber(
                analytics.aiCalls
            ),

        filterAiCalls:
            validAnalyticsNumber(
                analytics.filterAiCalls
            ),

        aiDurationSeconds:
            validAnalyticsNumber(
                analytics.aiDurationSeconds
            ),

        filterDurationSeconds:
            validAnalyticsNumber(
                analytics.filterDurationSeconds
            ),

        totalDurationSeconds:
            validAnalyticsNumber(
                analytics.totalDurationSeconds
            ),

        bedrockLatencyMs:
            validAnalyticsNumber(
                analytics.bedrockLatencyMs
            ),

        extractedFields:
            validAnalyticsNumber(
                analytics.extractedFields
            ),

        retainedFields:
            validAnalyticsNumber(
                analytics.retainedFields
            ),

        extractedTables:
            validAnalyticsNumber(
                analytics.extractedTables
            ),

        retainedTables:
            validAnalyticsNumber(
                analytics.retainedTables
            ),

        stopReason:
            validAnalyticsText(
                analytics.stopReason
            ),

        configVersion:
            validAnalyticsText(
                analytics.configVersion
            ),

        status:

            analytics.status === "Success"

                ? "Success"

                : analytics.status === "Failed"

                    ? "Failed"

                    : "Unknown",

        errorStage:
            validAnalyticsText(
                analytics.errorStage,
                "-"
            )

    };

}


// =====================================================
// 34. LOAD ANALYTICS HISTORY
// =====================================================

function loadScanAnalytics() {

    try {

        const stored = sessionStorage.getItem(
            ANALYTICS_STORAGE_KEY
        );

        const parsed = stored

            ? JSON.parse(stored)

            : [];

        scanAnalyticsHistory =

            Array.isArray(parsed)

                ? parsed
                    .map(normalizeAnalytics)
                    .filter(Boolean)

                : [];

    } catch {

        scanAnalyticsHistory = [];

    }

}


// =====================================================
// 35. SAVE ANALYTICS HISTORY
// =====================================================

function saveScanAnalytics() {

    try {

        sessionStorage.setItem(

            ANALYTICS_STORAGE_KEY,

            JSON.stringify(
                scanAnalyticsHistory
            )

        );

    } catch {

        console.warn(
            "Analytics could not be saved to session storage."
        );

    }

}


// =====================================================
// 36. RECORD EVERY SCAN
// =====================================================

function recordScanAnalytics(analytics) {

    const record =
        normalizeAnalytics(analytics);

    if (!record) return;

    const existingIndex =
        scanAnalyticsHistory.findIndex(

            item =>
                item.scanId === record.scanId

        );

    if (existingIndex >= 0) {

        scanAnalyticsHistory[existingIndex] =
            record;

    } else {

        scanAnalyticsHistory.unshift(record);

    }

    saveScanAnalytics();

    // Automatically update the table
    // whenever a scan finishes.

    if (developerAuthenticated) {

        renderAnalyticsDashboard();

    }

}


// =====================================================
// 37. FORMAT ANALYTICS VALUES
// =====================================================

function formatAnalyticsNumber(value) {

    return validAnalyticsNumber(value) !== null

        ? value.toLocaleString("en-IN")

        : "N/A";

}


function formatAnalyticsTime(value) {

    return validAnalyticsNumber(value) !== null

        ? value.toFixed(2) + " sec"

        : "N/A";

}


function formatAnalyticsFileSize(bytes) {

    if (
        validAnalyticsNumber(bytes) === null
    ) {

        return "N/A";

    }

    if (bytes >= 1024 * 1024) {

        return (
            bytes / (1024 * 1024)
        ).toFixed(2) + " MB";

    }

    return (
        bytes / 1024
    ).toFixed(2) + " KB";

}


function formatAnalyticsDate(value) {

    if (typeof value !== "string") {

        return "N/A";

    }

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {

        return "N/A";

    }

    return date.toLocaleString(

        "en-IN",

        {

            timeZone: "Asia/Kolkata",

            day: "2-digit",

            month: "short",

            year: "numeric",

            hour: "2-digit",

            minute: "2-digit",

            second: "2-digit"

        }

    );

}


// =====================================================
// 38. ANALYTICS SUMMARY
// =====================================================

function updateAnalyticsSummary() {

    const totalScans =
        scanAnalyticsHistory.length;

    const successfulScans =
        scanAnalyticsHistory.filter(

            item => item.status === "Success"

        ).length;

    const failedScans =
        scanAnalyticsHistory.filter(

            item => item.status === "Failed"

        ).length;

    function sumKnownValues(key) {

        const values =
            scanAnalyticsHistory

                .map(item => item[key])

                .filter(
                    value =>
                        validAnalyticsNumber(value) !== null
                );

        if (
            totalScans > 0 &&
            values.length === 0
        ) {

            return null;

        }

        return values.reduce(

            (total, value) => total + value,

            0

        );

    }

    const validDurations =
        scanAnalyticsHistory

            .map(
                item =>
                    item.totalDurationSeconds
            )

            .filter(
                value =>
                    validAnalyticsNumber(value) !== null
            );

    const averageTime =

        validDurations.length > 0

            ? validDurations.reduce(

                (total, value) =>
                    total + value,

                0

            ) / validDurations.length

            : null;

    const summary = {

        analyticsTotalScans:
            formatAnalyticsNumber(totalScans),

        analyticsSuccessScans:
            formatAnalyticsNumber(successfulScans),

        analyticsFailedScans:
            formatAnalyticsNumber(failedScans),

        analyticsInputTokens:
            formatAnalyticsNumber(
                sumKnownValues("inputTokens")
            ),

        analyticsOutputTokens:
            formatAnalyticsNumber(
                sumKnownValues("outputTokens")
            ),

        analyticsTotalTokens:
            formatAnalyticsNumber(
                sumKnownValues("totalTokens")
            ),

        analyticsAverageTime:
            formatAnalyticsTime(averageTime)

    };

    Object.entries(summary).forEach(

        ([id, value]) => {

            if (elements[id]) {

                elements[id].textContent =
                    value;

            }

        }

    );

}


// =====================================================
// 39. RENDER DYNAMIC ANALYTICS TABLE
// =====================================================

function renderAnalyticsDashboard() {

    if (!developerAuthenticated) {

        return;

    }

    updateAnalyticsSummary();

    const tbody =
        elements.analyticsTableBody;

    if (!tbody) return;

    tbody.replaceChildren();

    if (scanAnalyticsHistory.length === 0) {

        const row =
            document.createElement("tr");

        const cell =
            document.createElement("td");

        cell.colSpan = 27;

        cell.className =
            "analytics-empty";

        cell.textContent =
            "No scans recorded in this browser session.";

        row.appendChild(cell);

        tbody.appendChild(row);

        return;

    }

    scanAnalyticsHistory.forEach(

        (record, index) => {

            const row =
                document.createElement("tr");

            const values = [

                index + 1,

                formatAnalyticsDate(
                    record.timestamp
                ),

                record.documentType,

                record.modelName,

                formatAnalyticsNumber(
                    record.inputTokens
                ),

                formatAnalyticsNumber(
                    record.outputTokens
                ),

                formatAnalyticsNumber(
                    record.totalTokens
                ),

                formatAnalyticsTime(
                    record.aiDurationSeconds
                ),

                formatAnalyticsTime(
                    record.filterDurationSeconds
                ),

                formatAnalyticsTime(
                    record.totalDurationSeconds
                ),

                record.status,

                formatAnalyticsFileSize(
                    record.fileSizeBytes
                ),

                record.mimeType,

                formatAnalyticsNumber(
                    record.aiCalls
                ),

                formatAnalyticsNumber(
                    record.filterAiCalls
                ),

                formatAnalyticsNumber(
                    record.extractedFields
                ),

                formatAnalyticsNumber(
                    record.retainedFields
                ),

                formatAnalyticsNumber(
                    record.extractedTables
                ),

                formatAnalyticsNumber(
                    record.retainedTables
                ),

                record.stopReason,

                record.errorStage,

                record.bedrockRegion,

                formatAnalyticsNumber(
                    record.maxOutputTokens
                ),

                formatAnalyticsNumber(
                    record.cacheReadInputTokens
                ),

                formatAnalyticsNumber(
                    record.cacheWriteInputTokens
                ),

                record.configVersion,

                record.scanId

            ];

            values.forEach(

                (value, columnIndex) => {

                    const cell =
                        document.createElement("td");

                    cell.textContent =
                        String(value ?? "N/A");

                    if (
                        columnIndex >= 4 &&
                        columnIndex <= 6
                    ) {

                        cell.classList.add(
                            "analytics-token-cell"
                        );

                    }

                    if (columnIndex === 10) {

                        if (
                            record.status === "Success"
                        ) {

                            cell.className =
                                "analytics-status-success";

                        } else if (
                            record.status === "Failed"
                        ) {

                            cell.className =
                                "analytics-status-failed";

                        }

                    }

                    row.appendChild(cell);

                }

            );

            tbody.appendChild(row);

        }

    );

}


// =====================================================
// 40. CLEAR ANALYTICS HISTORY
// =====================================================

function clearAnalyticsHistory() {

    if (!developerAuthenticated) {

        return;

    }

    const confirmed = window.confirm(

        "Clear all analytics for this browser session?"

    );

    if (!confirmed) return;

    scanAnalyticsHistory = [];

    try {

        sessionStorage.removeItem(
            ANALYTICS_STORAGE_KEY
        );

    } catch {

        console.warn(
            "Unable to clear analytics session storage."
        );

    }

    renderAnalyticsDashboard();

}


// =====================================================
// 41. START APPLICATION
// =====================================================

if (document.readyState === "loading") {

    document.addEventListener(

        "DOMContentLoaded",

        initializeApplication,

        { once: true }

    );

} else {

    initializeApplication();

}
