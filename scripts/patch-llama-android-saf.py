"""Use the app's Storage Access Framework descriptors in the pinned Android build."""
from pathlib import Path
from shutil import copyfile
import sys

source = Path(sys.argv[1])
ggml = source / "ggml/src/ggml.c"
copyfile(Path(__file__).with_name("llama-android-saf.h"), ggml.with_name("llama-android-saf.h"))


def replace(path, original, replacement):
    text = path.read_text()
    if text.count(original) != 1:
        raise SystemExit(f"Unexpected pinned llama.cpp source in {path}")
    path.write_text(text.replace(original, replacement))


signature = "FILE * ggml_fopen(const char * fname, const char * mode) {"
replace(ggml, signature, f'''#ifdef __ANDROID__
#include "llama-android-saf.h"
#endif

{signature}
#ifdef __ANDROID__
    if (strcmp(mode, "rb") == 0) {{
        if (strcmp(fname, DD_SAF_MODEL) == 0) {{
            return dd_saf_open(0);
        }}
        if (strcmp(fname, DD_SAF_PROJECTOR) == 0) {{
            return dd_saf_open(1);
        }}
    }}
#endif''')

# Vision tensor reads use an input stream in upstream code. Android uses the
# same seekable FILE interface as the GGUF loader, preserving ordinary paths.
vision = source / "tools/mtmd/mtmd-impl.h"
replace(vision, "#ifdef _WIN32\nstatic std::ifstream open_ifstream_binary", '''#ifdef __ANDROID__
class mtmd_binary_stream {
    std::unique_ptr<FILE, decltype(&fclose)> file{nullptr, &fclose};
    bool ok = true;

public:
    mtmd_binary_stream() = default;
    explicit mtmd_binary_stream(const std::string & fname)
        : file(ggml_fopen(fname.c_str(), "rb"), &fclose) {}
    explicit operator bool() const { return file != nullptr && ok; }
    void seekg(std::streamoff offset, std::ios_base::seekdir direction) {
        ok = file != nullptr && direction == std::ios::beg && fseeko(file.get(), offset, SEEK_SET) == 0;
    }
    mtmd_binary_stream & read(char * dst, std::streamsize length) {
        ok = ok && file != nullptr && length >= 0 &&
            fread(dst, 1, static_cast<size_t>(length), file.get()) == static_cast<size_t>(length);
        return *this;
    }
    void close() { file.reset(); }
};

static mtmd_binary_stream open_ifstream_binary(const std::string & fname) {
    return mtmd_binary_stream(fname);
}
#elif defined(_WIN32)
static std::ifstream open_ifstream_binary''')
replace(source / "tools/mtmd/mtmd.cpp", "    std::ifstream f;", "    decltype(open_ifstream_binary(std::string{})) f;")
