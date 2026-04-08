"""
GEO-SEO Web Application
Provides a web interface for GEO audits powered by Claude Code CLI.
"""

import asyncio
import json
import os
import re
import subprocess
import threading
import time
import uuid
import queue
from pathlib import Path

from flask import Flask, request, render_template, Response, jsonify, send_file

BASE_DIR = Path(__file__).resolve().parent

app = Flask(__name__,
            static_folder=str(BASE_DIR / "static"),
            template_folder=str(BASE_DIR / "templates"),
            instance_path=str(BASE_DIR / "instance"))

# Store active audit results
RESULTS_DIR = BASE_DIR / "results"
RESULTS_DIR.mkdir(exist_ok=True)

# Project root for Claude CLI working directory
PROJECT_ROOT = BASE_DIR.parent


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/audit/stream")
def audit_stream():
    """SSE endpoint: streams Claude CLI output in real-time."""
    url = request.args.get("url", "").strip()
    mode = request.args.get("mode", "audit")

    if not url or not url.startswith(("http://", "https://")):
        def error_stream():
            yield f"data: {json.dumps({'type': 'error', 'message': 'Invalid URL'})}\n\n"
        return Response(error_stream(), mimetype="text/event-stream")

    audit_id = str(uuid.uuid4())[:8]
    result_file = RESULTS_DIR / f"{audit_id}.json"

    # Map mode to /geo command
    commands = {
        "audit": f"/geo audit {url}",
        "quick": f"/geo quick {url}",
        "citability": f"/geo citability {url}",
        "crawlers": f"/geo crawlers {url}",
        "technical": f"/geo technical {url}",
        "content": f"/geo content {url}",
        "schema": f"/geo schema {url}",
        "platforms": f"/geo platforms {url}",
        "brands": f"/geo brands {url}",
        "llmstxt": f"/geo llmstxt {url}",
    }
    command = commands.get(mode, f"/geo audit {url}")

    def event_generator():
        yield f"data: {json.dumps({'type': 'status', 'phase': 'starting', 'message': 'Starting analysis...', 'audit_id': audit_id})}\n\n"

        max_retries = 3
        for attempt in range(max_retries):
            try:
                model = "sonnet"
                cmd_args = ["claude", "-p", command,
                            "--output-format", "stream-json", "--verbose",
                            "--fallback-model", "sonnet"]

                if attempt > 0:
                    yield f"data: {json.dumps({'type': 'status', 'phase': 'retrying', 'message': f'API overloaded, retrying ({attempt+1}/{max_retries})...'})}\n\n"
                    time.sleep(5 * attempt)

                proc = subprocess.Popen(
                    cmd_args,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    stdin=subprocess.DEVNULL,
                    cwd=str(PROJECT_ROOT),
                )

                assistant_text = ""
                got_result = False

                for raw_line in proc.stdout:
                    decoded = raw_line.decode("utf-8").strip()
                    if not decoded:
                        continue

                    try:
                        chunk = json.loads(decoded)
                    except json.JSONDecodeError:
                        continue

                    msg_type = chunk.get("type", "")

                    if msg_type == "assistant":
                        content = chunk.get("message", {}).get("content", [])
                        for block in content:
                            if block.get("type") == "text":
                                text = block.get("text", "")
                                assistant_text += text
                                yield f"data: {json.dumps({'type': 'content', 'text': text})}\n\n"

                    elif msg_type == "content_block_delta":
                        delta = chunk.get("delta", {})
                        if delta.get("type") == "text_delta":
                            text = delta.get("text", "")
                            assistant_text += text
                            yield f"data: {json.dumps({'type': 'content', 'text': text})}\n\n"

                    elif msg_type == "result":
                        result_text = chunk.get("result", "")
                        if result_text:
                            assistant_text = result_text

                        scores = extract_scores(assistant_text)
                        structured = extract_structured_data(assistant_text)
                        result_data = {
                            "audit_id": audit_id,
                            "url": url,
                            "mode": mode,
                            "result": assistant_text,
                            "scores": scores,
                            "executive_summary": structured.get("executive_summary", ""),
                            "findings": structured.get("findings", []),
                            "quick_wins": structured.get("quick_wins", []),
                            "medium_term": structured.get("medium_term", []),
                            "strategic": structured.get("strategic", []),
                            "crawler_access": structured.get("crawler_access", {}),
                            "cost_usd": chunk.get("total_cost_usd", 0),
                            "duration_ms": chunk.get("duration_ms", 0),
                            "timestamp": time.time(),
                        }

                        with open(result_file, "w") as f:
                            json.dump(result_data, f, ensure_ascii=False, indent=2)

                        yield f"data: {json.dumps({'type': 'scores', 'scores': scores})}\n\n"
                        yield f"data: {json.dumps(dict(type='structured', **structured))}\n\n"
                        yield f"data: {json.dumps({'type': 'complete', 'audit_id': audit_id, 'cost_usd': result_data['cost_usd'], 'duration_ms': result_data['duration_ms']})}\n\n"
                        got_result = True

                    elif msg_type == "system":
                        system_msg = chunk.get("message", "")
                        if system_msg:
                            yield f"data: {json.dumps({'type': 'status', 'phase': 'processing', 'message': system_msg[:200]})}\n\n"

                proc.wait()

                if proc.returncode != 0 and not got_result:
                    stderr = proc.stderr.read().decode()
                    if "overloaded" in stderr.lower() or "529" in stderr:
                        if attempt < max_retries - 1:
                            continue  # retry
                    yield f"data: {json.dumps({'type': 'error', 'message': f'Process exited with code {proc.returncode}: {stderr[:500]}'})}\n\n"

                break  # success or non-retryable error

            except Exception as e:
                if attempt < max_retries - 1:
                    continue
                yield f"data: {json.dumps({'type': 'error', 'message': str(e)})}\n\n"

        yield 'data: {"type": "done"}\n\n'

    return Response(event_generator(), mimetype="text/event-stream")


@app.route("/api/result/<audit_id>")
def get_result(audit_id):
    """Get stored audit result by ID."""
    result_file = RESULTS_DIR / f"{audit_id}.json"
    if not result_file.exists():
        return jsonify({"error": "Result not found"}), 404
    with open(result_file) as f:
        return jsonify(json.load(f))


@app.route("/api/pdf/<audit_id>")
def get_pdf(audit_id):
    """Generate and return PDF for an audit."""
    result_file = RESULTS_DIR / f"{audit_id}.json"
    if not result_file.exists():
        return jsonify({"error": "Result not found"}), 404

    pdf_file = RESULTS_DIR / f"{audit_id}.pdf"

    with open(result_file) as f:
        data = json.load(f)

    scores = data.get("scores", {})
    pdf_data = {
        "url": data.get("url", ""),
        "brand_name": extract_brand(data.get("url", "")),
        "date": time.strftime("%Y-%m-%d"),
        "geo_score": scores.get("composite", 0),
        "scores": {
            "ai_citability": scores.get("ai_citability", 0),
            "brand_authority": scores.get("brand_authority", 0),
            "content_eeat": scores.get("content_eeat", 0),
            "technical": scores.get("technical", 0),
            "schema": scores.get("schema", 0),
            "platform_optimization": scores.get("platform_optimization", 0),
        },
        "platforms": scores.get("platforms", {
            "Google AI Overviews": 0,
            "ChatGPT": 0,
            "Perplexity": 0,
            "Gemini": 0,
            "Bing Copilot": 0,
        }),
        "executive_summary": data.get("executive_summary", ""),
        "findings": data.get("findings", []),
        "quick_wins": data.get("quick_wins", []),
        "medium_term": data.get("medium_term", []),
        "strategic": data.get("strategic", []),
        "crawler_access": data.get("crawler_access", {}),
    }

    pdf_json = RESULTS_DIR / f"{audit_id}_pdf_data.json"
    with open(pdf_json, "w") as f:
        json.dump(pdf_data, f, ensure_ascii=False)

    script = Path.home() / ".claude" / "skills" / "geo" / "scripts" / "generate_pdf_report.py"
    subprocess.run(
        ["python3", str(script), str(pdf_json), str(pdf_file)],
        capture_output=True,
    )

    if pdf_file.exists():
        return send_file(str(pdf_file), download_name=f"GEO-Report-{audit_id}.pdf", mimetype="application/pdf")
    return jsonify({"error": "PDF generation failed"}), 500


def extract_brand(url):
    try:
        from urllib.parse import urlparse
        host = urlparse(url).hostname or ""
        host = host.replace("www.", "")
        return host.split(".")[0].capitalize()
    except Exception:
        return "Unknown"


def extract_scores(text):
    scores = {
        "composite": 0,
        "ai_citability": 0,
        "brand_authority": 0,
        "content_eeat": 0,
        "technical": 0,
        "schema": 0,
        "platform_optimization": 0,
        "platforms": {},
    }
    if not text:
        return scores

    m = re.search(r"(?:Composite|GEO)\s*(?:GEO\s*)?Score[:\s]*(\d+)\s*/\s*100", text, re.IGNORECASE)
    if m:
        scores["composite"] = int(m.group(1))

    patterns = {
        "ai_citability": r"(?:AI\s*)?Citability.*?(\d+)\s*/\s*100",
        "brand_authority": r"Brand\s*(?:Authority)?.*?(\d+)\s*/\s*100",
        "content_eeat": r"Content.*?E-?E-?A-?T.*?(\d+)\s*/\s*100",
        "technical": r"Technical\s*(?:Foundations?)?.*?(\d+)\s*/\s*100",
        "schema": r"(?:Structured\s*Data|Schema).*?(\d+)\s*/\s*100",
        "platform_optimization": r"Platform\s*(?:Optimization)?.*?(\d+)\s*/\s*100",
    }
    for key, pattern in patterns.items():
        m = re.search(pattern, text, re.IGNORECASE)
        if m:
            scores[key] = int(m.group(1))

    platform_patterns = {
        "Google AI Overviews": r"Google\s*AI\s*Overviews?.*?(\d+)\s*/\s*100",
        "ChatGPT": r"ChatGPT.*?(\d+)\s*/\s*100",
        "Perplexity": r"Perplexity.*?(\d+)\s*/\s*100",
        "Gemini": r"(?:Google\s*)?Gemini.*?(\d+)\s*/\s*100",
        "Bing Copilot": r"Bing\s*Copilot.*?(\d+)\s*/\s*100",
    }
    for name, pattern in platform_patterns.items():
        m = re.search(pattern, text, re.IGNORECASE)
        if m:
            scores["platforms"][name] = int(m.group(1))

    return scores


def extract_structured_data(text):
    """Extract findings, actions, executive summary, and crawler data from audit text."""
    data = {
        "executive_summary": "",
        "findings": [],
        "quick_wins": [],
        "medium_term": [],
        "strategic": [],
        "crawler_access": {},
    }
    if not text:
        return data

    try:
        # Executive Summary
        m = re.search(r'#+\s*Executive\s+Summary\s*\n+([\s\S]*?)(?=\n#+\s)', text, re.IGNORECASE)
        if m:
            s = m.group(1).strip()
            s = re.sub(r'\*\*(.+?)\*\*', r'\1', s)
            s = re.sub(r'\s+', ' ', s)
            data['executive_summary'] = s[:2000]

        # Findings: **[SEVERITY] Title** followed by description
        for fm in re.finditer(
            r'\*\*\[?(CRITICAL|HIGH|MEDIUM|LOW)\]?\s*[:\-]\s*(.+?)\*\*\s*\n([\s\S]*?)(?=\*\*\[?(?:CRITICAL|HIGH|MEDIUM|LOW)|\n#{2,}|\Z)',
            text, re.IGNORECASE
        ):
            desc = fm.group(3).strip()
            desc = re.sub(r'\*\*(.+?)\*\*', r'\1', desc)
            desc = ' '.join(desc.split())
            if desc and len(desc) > 10:
                data['findings'].append({
                    'severity': fm.group(1).lower(),
                    'title': fm.group(2).strip().rstrip('*:'),
                    'description': desc[:500]
                })

        # Bullet format: - [SEVERITY] Title — Description
        if not data['findings']:
            for fm in re.finditer(
                r'[-*]\s*\[?(CRITICAL|HIGH|MEDIUM|LOW)\]?\s*[:\-]?\s*(.+?)(?:\s+[\u2013\u2014-]{1,2}\s+)(.+?)(?=\n[-*]\s*\[?(?:CRITICAL|HIGH|MEDIUM|LOW)|\n\n|\Z)',
                text, re.IGNORECASE
            ):
                data['findings'].append({
                    'severity': fm.group(1).lower(),
                    'title': re.sub(r'\*\*(.+?)\*\*', r'\1', fm.group(2).strip()),
                    'description': fm.group(3).strip()[:500]
                })

        # Table format findings
        if not data['findings']:
            for fm in re.finditer(
                r'\|\s*(Critical|High|Medium|Low)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|',
                text, re.IGNORECASE
            ):
                title = fm.group(2).strip()
                if title.lower() not in ('finding', 'title', 'issue', '---', ''):
                    data['findings'].append({
                        'severity': fm.group(1).strip().lower(),
                        'title': title,
                        'description': fm.group(3).strip()[:500]
                    })

        # Parse numbered/bulleted action items from a text section
        def parse_actions(section_text):
            actions = []
            for line in section_text.strip().split('\n'):
                line = line.strip()
                am = re.match(r'(?:\d+[.)]\s*|[-*]\s+)(.*)', line)
                if am:
                    item = am.group(1).strip()
                    if item and len(item) > 5:
                        item = re.sub(r'\*\*(.+?)\*\*', r'\1', item)
                        split_done = False
                        for sep in [' \u2014 ', ' -- ', ' \u2013 ']:
                            if sep in item:
                                parts = item.split(sep, 1)
                                actions.append({'action': parts[0].strip(), 'impact': parts[1].strip()})
                                split_done = True
                                break
                        if not split_done:
                            actions.append({'action': item, 'impact': ''})
            return actions[:10]

        # Quick Wins
        m = re.search(
            r'#+\s*(?:Quick\s+Wins?|Immediate\s+Actions?)\s*(?:\([^)]*\))?\s*\n+([\s\S]*?)(?=\n#{2,}|\Z)',
            text, re.IGNORECASE
        )
        if m:
            data['quick_wins'] = parse_actions(m.group(1))

        # Medium-term
        m = re.search(
            r'#+\s*Medium[- ]Term[^#\n]*\n+([\s\S]*?)(?=\n#{2,}|\Z)',
            text, re.IGNORECASE
        )
        if m:
            data['medium_term'] = parse_actions(m.group(1))

        # Strategic
        m = re.search(
            r'#+\s*Strategic[^#\n]*\n+([\s\S]*?)(?=\n#{2,}|\Z)',
            text, re.IGNORECASE
        )
        if m:
            data['strategic'] = parse_actions(m.group(1))

        # Crawler access from markdown table
        for cm in re.finditer(
            r'\|\s*([\w][\w-]*)\s*\|\s*([^|]+?)\s*\|\s*(Allowed|Blocked|Restricted)\s*\|\s*([^|]+?)\s*\|',
            text, re.IGNORECASE
        ):
            name = cm.group(1).strip()
            if name.lower() not in ('crawler', 'bot', 'name', 'user', ''):
                data['crawler_access'][name] = {
                    'platform': cm.group(2).strip().strip('-').strip(),
                    'status': cm.group(3).strip(),
                    'recommendation': cm.group(4).strip().strip('-').strip()
                }

    except Exception:
        pass

    return data


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8090))
    app.run(host="0.0.0.0", port=port, debug=False)
