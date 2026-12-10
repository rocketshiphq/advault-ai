# Third-party notices

AdVault's own code is MIT licensed (see [LICENSE](LICENSE)). It bundles no third-party source code, fonts or
images. The components below are downloaded at run or build time and keep their own licences.

| Component | Use | Licence |
| --- | --- | --- |
| [Firebase JavaScript SDK](https://github.com/firebase/firebase-js-sdk) | Website sign-in, loaded from `www.gstatic.com` | Apache License 2.0 |
| [Flask](https://github.com/pallets/flask), [Werkzeug](https://github.com/pallets/werkzeug) | API framework | BSD 3-Clause |
| [Gunicorn](https://github.com/benoitc/gunicorn) | API server | MIT |
| [Requests](https://github.com/psf/requests) | Media downloads | Apache License 2.0 |
| [Firebase Admin SDK for Python](https://github.com/firebase/firebase-admin-python), [Google Cloud client libraries](https://github.com/googleapis/google-cloud-python) | Auth, Firestore and Cloud Storage | Apache License 2.0 |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) | Transcription | MIT |
| [Whisper "small" model](https://github.com/openai/whisper) (CTranslate2 conversion, downloaded when the image is built) | Transcription model weights | MIT |
| [FFmpeg](https://ffmpeg.org/) (Debian package installed in the container image) | Audio extraction for transcription | LGPL 2.1 or later / GPL 2 or later, depending on the build |
| [pytest](https://github.com/pytest-dev/pytest) | Tests | MIT |

Python versions are pinned in `backend/requirements.txt` and `backend/requirements-dev.txt`. A container image
built from `backend/Dockerfile` contains FFmpeg and the other Debian packages from `python:3.12-slim`, under
their own licences. If you redistribute that image, include their notices.

Platform names (Meta, Facebook, Instagram, TikTok, Pinterest, YouTube, LinkedIn, Chrome) are trademarks of
their owners. They are used only to describe compatibility.
