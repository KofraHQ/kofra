# AI assistant

Kofra can use a large language model to help people write and to help admins understand the
store. It's **optional** and **off by default**. It works with any endpoint that speaks the
OpenAI **chat completions** API, so you can use a hosted service or a model on your own
hardware.

## What it does

| Who | Feature | Where |
| --- | --- | --- |
| Publishers | Draft a listing (summary and description) from a name and a few notes | **Publish an app** → *Draft with AI*; **Manage** → *Improve with AI* |
| Publishers | Turn a list of changes into release notes | **Manage** → *Draft from changes* |
| Publishers | Write alt text for screenshots (needs a vision model) | **Manage** → screenshots → *Write alt text* |
| Admins | Analyse the store and point out what needs attention | **Admin → Overview** → *Analyse the store* |

The assistant only fills in fields. People review and edit everything before it's saved.

## Connect an endpoint

Admins connect it in the setup wizard's last step, or later in **Admin → Settings → AI
assistant**:

| Field | Example |
| --- | --- |
| Endpoint base URL | The address that ends just before `/chat/completions` |
| Model | The model name the endpoint expects |
| Vision model (optional) | A model that accepts images, for alt text. Empty means use the main model |
| API key (optional) | Sent as `Authorization: Bearer …` |

Choose **Save and test** to save the settings, send a one-word request and see the reply and response time.

Kofra calls internal and local addresses, such as Ollama on `localhost`. It refuses cloud metadata and link-local
addresses (such as `169.254.169.254`), and addresses with a user name or password in them.

### Examples

| Provider | Base URL | Model |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Azure OpenAI | `https://<resource>.openai.azure.com/openai/deployments/<deployment>` (with an `api-version` your proxy adds) | your deployment |
| Ollama | `http://localhost:11434/v1` | `qwen2.5:14b`, `llama3.1:8b` |
| vLLM | `http://gpu-box:8000/v1` | the served model name |
| LM Studio | `http://localhost:1234/v1` | the loaded model |

Models that put their reasoning in `<think>` tags are fine: Kofra removes it.

## Security and privacy

- The API key is **encrypted** (AES-256-GCM) with the server's secret before it's stored. It is
  never sent to browsers or shown again; leave the field empty to keep the saved key.
- Requests go **from the Kofra server** to the endpoint, never from people's browsers.
- What's sent:
  - **listings and release notes**: what the publisher typed (name, type, summary, notes,
    file names);
  - **alt text**: the screenshot image;
  - **store insights**: per-app totals for the last 30 days (installs, ratings, screenshots
    count, description length, platforms, open issues, crashes), totals for the store, and the
    text of up to ten recent reviews rated 3 stars or lower. No names, emails or device IDs.
- To keep everything in-house, use a model you host (Ollama, vLLM) on your network.

## Turning it off

**Admin → Settings → AI assistant → Turn off** removes the endpoint and the key. The AI buttons
disappear for everyone.

## Troubleshooting

| Message | Fix |
| --- | --- |
| *fetch failed* or a timeout | Check the base URL from the Kofra server itself (`curl <base>/models`). It must be reachable from the server, not just from your laptop |
| *The AI endpoint returned 401* (or 403) | Check the API key, and for Azure the deployment and API version |
| *The AI endpoint returned 404* | The base URL is wrong: it should end before `/chat/completions`, usually with `/v1` |
| *The AI reply wasn't in the expected format* | The model didn't return the JSON Kofra asked for. Try again, or use a larger or instruction-tuned model |
| Alt text fails | The model doesn't accept images. Set a vision model |
| Slow replies | Requests time out after 60 seconds. Use a smaller model or a GPU |
