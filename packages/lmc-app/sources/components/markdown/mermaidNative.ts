import { scriptJson } from './scriptJson';

/** The release that is vendored for the web; pinned, so what runs never changes by itself. */
export const MERMAID_CDN_URL = 'https://cdn.jsdelivr.net/npm/mermaid@11.12.2/dist/mermaid.min.js';

/**
 * Runs inside the native WebView. The markup is cleaned in a document that runs nothing and only then
 * put on the page. Labels are drawn as SVG text there, so `foreignObject` is never needed.
 */
export const NATIVE_SVG_SANITIZER = `function cleanSvg(markup) {
    var doc = new DOMParser().parseFromString(markup, 'text/html');
    var banned = /^(?:script|iframe|frame|object|embed|base|meta|link|foreignobject|form|input|button|textarea|select|audio|video|animate|animatetransform|animatemotion|set)$/;
    Array.prototype.slice.call(doc.querySelectorAll('*')).forEach(function (node) {
        if (banned.test(node.tagName.toLowerCase())) { node.remove(); return; }
        Array.prototype.slice.call(node.attributes).forEach(function (attr) {
            var name = attr.name.toLowerCase();
            var address = attr.value.replace(/[\\u0000-\\u0020\\u007f]+/g, '');
            if (name.indexOf('on') === 0 || name === 'srcdoc' || name === 'formaction'
                || (/^(?:xlink:)?href$|^src$|^action$/.test(name) && !/^(?:#|https?:\\/\\/|mailto:)/i.test(address))) node.removeAttribute(attr.name);
        });
    });
    return doc.querySelector('svg');
}`;

export function nativeMermaidHtml({ content, background, dark }: { content: string; background: string; dark: boolean }): string {
    // The diagram goes in as JSON, never as markup.
    return `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <script src="${MERMAID_CDN_URL}"></script>
            <style>
                body {
                    margin: 0;
                    padding: 16px;
                    background-color: ${background};
                }
                #mermaid-container {
                    display: flex;
                    justify-content: center;
                    align-items: center;
                    width: 100%;
                }
                #mermaid-container svg {
                    max-width: 100%;
                    height: auto;
                }
                .error {
                    color: #ff6b6b;
                    font-family: monospace;
                    white-space: pre-wrap;
                }
            </style>
        </head>
        <body>
            <div id="mermaid-container"></div>
            <script>
                ${NATIVE_SVG_SANITIZER}

                function reportHeight() {
                    const height = Math.max(
                        document.body.scrollHeight,
                        document.documentElement.scrollHeight
                    );
                    if (window.ReactNativeWebView) {
                        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'dimensions', height: height }));
                    }
                }

                (async function() {
                    const content = ${scriptJson(content)};
                    const container = document.getElementById('mermaid-container');

                    try {
                        mermaid.initialize({
                            startOnLoad: false,
                            securityLevel: 'strict',
                            maxTextSize: 50000,
                            maxEdges: 500,
                            htmlLabels: false,
                            flowchart: { htmlLabels: false },
                            secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'maxEdges', 'htmlLabels', 'flowchart'],
                            theme: '${dark ? 'dark' : 'default'}'
                        });

                        const { svg } = await mermaid.render('mermaid-diagram', content);
                        const safe = cleanSvg(svg);
                        if (!safe) throw new Error('No diagram');
                        container.replaceChildren(document.importNode(safe, true));
                    } catch (error) {
                        const note = document.createElement('div');
                        note.className = 'error';
                        note.textContent = 'Diagram error: ' + (error.message || String(error));
                        container.replaceChildren(note);
                    }

                    // SVG sizing can settle asynchronously, so report again after a delay
                    requestAnimationFrame(() => {
                        reportHeight();
                        setTimeout(reportHeight, 200);
                    });
                })();
            </script>
        </body>
        </html>
    `;
}
