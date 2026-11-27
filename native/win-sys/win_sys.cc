#include <node_api.h>

#include <cstdint>
#include <cstring>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <tlhelp32.h>
#include <winternl.h>
#endif

namespace {

#ifdef _WIN32

constexpr ULONG kProcessCommandLineInformation = 60;
constexpr LONG kStatusInfoLengthMismatch = static_cast<LONG>(0xC0000004L);
constexpr LONG kStatusBufferTooSmall = static_cast<LONG>(0xC0000023L);
constexpr LONG kStatusBufferOverflow = static_cast<LONG>(0x80000005L);

using PFN_NtQueryInformationProcess = LONG(NTAPI*)(
    HANDLE ProcessHandle,
    ULONG ProcessInformationClass,
    PVOID ProcessInformation,
    ULONG ProcessInformationLength,
    PULONG ReturnLength);

PFN_NtQueryInformationProcess getNtQueryInformationProcess() {
  static PFN_NtQueryInformationProcess fn = []() -> PFN_NtQueryInformationProcess {
    HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
    if (!ntdll) return nullptr;
    return reinterpret_cast<PFN_NtQueryInformationProcess>(
        GetProcAddress(ntdll, "NtQueryInformationProcess"));
  }();
  return fn;
}

std::string wideToUtf8(const wchar_t* wstr, int wcharLen) {
  if (!wstr || wcharLen <= 0) return {};
  int bytes = WideCharToMultiByte(CP_UTF8, 0, wstr, wcharLen, nullptr, 0, nullptr, nullptr);
  if (bytes <= 0) return {};
  std::string out(static_cast<size_t>(bytes), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wstr, wcharLen, &out[0], bytes, nullptr, nullptr);
  return out;
}

std::wstring utf8ToWide(const std::string& s) {
  if (s.empty()) return {};
  int chars = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  if (chars <= 0) return {};
  std::wstring out(static_cast<size_t>(chars), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), &out[0], chars);
  return out;
}

void collectPostOrder(
    DWORD pid,
    DWORD selfPid,
    const std::unordered_map<DWORD, std::vector<DWORD>>& children,
    std::unordered_set<DWORD>& visited,
    std::vector<DWORD>& order) {
  if (pid == 0 || pid == 4 || pid == selfPid) return;
  if (!visited.insert(pid).second) return;
  auto it = children.find(pid);
  if (it != children.end()) {
    for (DWORD child : it->second) {
      collectPostOrder(child, selfPid, children, visited, order);
    }
  }
  order.push_back(pid);
}

#endif  // _WIN32

std::string getUtf8Arg(napi_env env, napi_value val) {
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, val, &type) != napi_ok || type != napi_string) return {};
  size_t len = 0;
  if (napi_get_value_string_utf8(env, val, nullptr, 0, &len) != napi_ok || len == 0) return {};
  std::string out(len + 1, '\0');
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, val, &out[0], out.size(), &copied) != napi_ok) return {};
  out.resize(copied);
  return out;
}

napi_value makeUtf8String(napi_env env, const std::string& s) {
  napi_value out = nullptr;
  napi_create_string_utf8(env, s.data(), s.size(), &out);
  return out;
}

napi_value ListProcesses(napi_env env, napi_callback_info /*info*/) {
  napi_value arr = nullptr;
  napi_create_array(env, &arr);

#ifdef _WIN32
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return arr;

  PROCESSENTRY32W entry{};
  entry.dwSize = sizeof(PROCESSENTRY32W);

  uint32_t index = 0;
  if (Process32FirstW(snap, &entry)) {
    do {
      napi_value obj = nullptr;
      napi_create_object(env, &obj);

      napi_value vPid = nullptr;
      napi_value vParent = nullptr;
      napi_value vName = nullptr;

      napi_create_uint32(env, entry.th32ProcessID, &vPid);
      napi_create_uint32(env, entry.th32ParentProcessID, &vParent);
      int nameLen = static_cast<int>(wcsnlen(entry.szExeFile, MAX_PATH));
      vName = makeUtf8String(env, wideToUtf8(entry.szExeFile, nameLen));

      napi_set_named_property(env, obj, "pid", vPid);
      napi_set_named_property(env, obj, "parent", vParent);
      napi_set_named_property(env, obj, "name", vName);
      napi_set_element(env, arr, index++, obj);
    } while (Process32NextW(snap, &entry));
  }
  CloseHandle(snap);
#endif

  return arr;
}

napi_value GetProcessCommandLine(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 1) return makeUtf8String(env, "");

  int64_t rawPid = 0;
  napi_valuetype type = napi_undefined;
  if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_number ||
      napi_get_value_int64(env, argv[0], &rawPid) != napi_ok || rawPid <= 0 || rawPid > 0xFFFFFFFFLL) {
    return makeUtf8String(env, "");
  }

#ifdef _WIN32
  PFN_NtQueryInformationProcess ntQuery = getNtQueryInformationProcess();
  if (!ntQuery) return makeUtf8String(env, "");

  HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, static_cast<DWORD>(rawPid));
  if (!hProc) return makeUtf8String(env, "");

  std::vector<BYTE> buf(4096, 0);
  ULONG needed = 0;
  LONG status = ntQuery(hProc, kProcessCommandLineInformation, buf.data(), static_cast<ULONG>(buf.size()), &needed);

  if ((status == kStatusInfoLengthMismatch || status == kStatusBufferTooSmall || status == kStatusBufferOverflow) &&
      needed > 0 && needed < 1024 * 1024) {
    buf.assign(needed + 64, 0);
    needed = 0;
    status = ntQuery(hProc, kProcessCommandLineInformation, buf.data(), static_cast<ULONG>(buf.size()), &needed);
  }

  CloseHandle(hProc);

  if (status < 0 || buf.size() < sizeof(UNICODE_STRING)) {
    return makeUtf8String(env, "");
  }

  const auto* us = reinterpret_cast<const UNICODE_STRING*>(buf.data());
  if (!us->Buffer || us->Length == 0) {
    return makeUtf8String(env, "");
  }

  const BYTE* bufStart = buf.data();
  const BYTE* bufEnd = bufStart + buf.size();
  const BYTE* strStart = reinterpret_cast<const BYTE*>(us->Buffer);
  const BYTE* strEnd = strStart + us->Length;
  if (strStart < bufStart || strEnd > bufEnd) {
    return makeUtf8String(env, "");
  }

  int wcharCount = static_cast<int>(us->Length / sizeof(wchar_t));
  return makeUtf8String(env, wideToUtf8(us->Buffer, wcharCount));
#else
  return makeUtf8String(env, "");
#endif
}

napi_value ReadRegistryString(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3] = {nullptr, nullptr, nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 3) return makeUtf8String(env, "");

#ifdef _WIN32
  std::string scope = getUtf8Arg(env, argv[0]);
  std::string subKey = getUtf8Arg(env, argv[1]);
  std::string valueName = getUtf8Arg(env, argv[2]);

  HKEY root = nullptr;
  if (scope == "HKLM") root = HKEY_LOCAL_MACHINE;
  else if (scope == "HKCU") root = HKEY_CURRENT_USER;
  else return makeUtf8String(env, "");

  std::wstring subKeyW = utf8ToWide(subKey);
  std::wstring valueNameW = utf8ToWide(valueName);

  DWORD byteSize = 0;
  LONG res = RegGetValueW(
      root,
      subKeyW.c_str(),
      valueNameW.c_str(),
      RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
      nullptr,
      nullptr,
      &byteSize);

  if (res != ERROR_SUCCESS || byteSize == 0 || byteSize > 1024 * 1024) {
    return makeUtf8String(env, "");
  }

  std::vector<wchar_t> data((byteSize / sizeof(wchar_t)) + 2, L'\0');
  DWORD actualBytes = static_cast<DWORD>(data.size() * sizeof(wchar_t));
  res = RegGetValueW(
      root,
      subKeyW.c_str(),
      valueNameW.c_str(),
      RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
      nullptr,
      data.data(),
      &actualBytes);

  if (res != ERROR_SUCCESS) {
    return makeUtf8String(env, "");
  }

  int wcharLen = static_cast<int>(wcsnlen(data.data(), data.size()));
  return makeUtf8String(env, wideToUtf8(data.data(), wcharLen));
#else
  return makeUtf8String(env, "");
#endif
}

napi_value KillProcessTree(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);

  int32_t killed = 0;
#ifdef _WIN32
  bool isArray = false;
  if (argc >= 1 && napi_is_array(env, argv[0], &isArray) == napi_ok && isArray) {
    uint32_t len = 0;
    napi_get_array_length(env, argv[0], &len);
    DWORD selfPid = GetCurrentProcessId();

    std::vector<DWORD> roots;
    roots.reserve(len);
    for (uint32_t i = 0; i < len; i++) {
      napi_value el = nullptr;
      if (napi_get_element(env, argv[0], i, &el) != napi_ok) continue;
      int64_t val = 0;
      napi_valuetype type = napi_undefined;
      if (napi_typeof(env, el, &type) == napi_ok && type == napi_number &&
          napi_get_value_int64(env, el, &val) == napi_ok &&
          val > 0 && val <= 0xFFFFFFFFLL) {
        DWORD pid = static_cast<DWORD>(val);
        if (pid != 4 && pid != selfPid) roots.push_back(pid);
      }
    }

    if (!roots.empty()) {
      std::unordered_map<DWORD, std::vector<DWORD>> children;
      HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
      if (snap != INVALID_HANDLE_VALUE) {
        PROCESSENTRY32W entry{};
        entry.dwSize = sizeof(PROCESSENTRY32W);
        if (Process32FirstW(snap, &entry)) {
          do {
            children[entry.th32ParentProcessID].push_back(entry.th32ProcessID);
          } while (Process32NextW(snap, &entry));
        }
        CloseHandle(snap);
      }

      std::unordered_set<DWORD> visited;
      std::vector<DWORD> order;
      for (DWORD rootPid : roots) {
        collectPostOrder(rootPid, selfPid, children, visited, order);
      }

      for (DWORD targetPid : order) {
        HANDLE hProc = OpenProcess(PROCESS_TERMINATE, FALSE, targetPid);
        if (hProc) {
          if (TerminateProcess(hProc, 1)) {
            killed++;
          }
          CloseHandle(hProc);
        }
      }
    }
  }
#endif

  napi_value result = nullptr;
  napi_create_int32(env, killed, &result);
  return result;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor descs[] = {
      {"listProcesses", nullptr, ListProcesses, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"getProcessCommandLine", nullptr, GetProcessCommandLine, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"readRegistryString", nullptr, ReadRegistryString, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"killProcessTree", nullptr, KillProcessTree, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(descs) / sizeof(descs[0]), descs);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
