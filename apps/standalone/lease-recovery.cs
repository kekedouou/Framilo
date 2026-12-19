// Recover only a proven-dead writer, keeping exclusivity through disposition.
// https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class FramiloLease {
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint Attr; public System.Runtime.InteropServices.ComTypes.FILETIME Created,Access,Written; public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex; }
 [StructLayout(LayoutKind.Sequential)] struct Disposition { [MarshalAs(UnmanagedType.Bool)] public bool DeleteFile; }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string name,uint access,uint sharing,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder b,uint n,uint flags);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle handle,int kind,ref Disposition info,uint size);
 [DllImport("kernel32.dll", EntryPoint="CreateHardLinkW", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
 static extern bool CreateHardLink(string link, string existing, IntPtr reserved);
 static bool Publish(string link, string stage) {
  // A deleted name can stay pending for a short time. Retry only exclusive
  // creation, never replace the name if a competing writer claimed it first.
  for (int attempt=0; attempt<32; attempt++) {
   if (CreateHardLink(link,stage,IntPtr.Zero)) return true;
   int error=Marshal.GetLastWin32Error();
   if (attempt==31 || (error!=5 && error!=32 && error!=80 && error!=183 && error!=303)) {
    Console.Error.WriteLine(error);
    return false;
   }
   System.Threading.Thread.Sleep(50);
  }
  return false;
 }
 static bool Retire(string file,string inode,string volume,uint links,byte[] expected) {
  using(var handle=CreateFile(file,0x80010000,0,IntPtr.Zero,3,0x00200080,IntPtr.Zero)) {
   if(handle.IsInvalid) return false;
   Info info; var finalPath=new StringBuilder(32768);
   if(!GetFileInformationByHandle(handle,out info)) return false;
   uint length=GetFinalPathNameByHandle(handle,finalPath,(uint)finalPath.Capacity,0);
   string final=finalPath.ToString(); if(final.StartsWith(@"\\?\")) final=final.Substring(4);
   ulong id=((ulong)info.HighIndex<<32)|info.LowIndex;
   if(length==0 || length>=finalPath.Capacity || !String.Equals(final,file,StringComparison.OrdinalIgnoreCase) ||
      id.ToString()!=inode || info.Volume.ToString()!=volume || info.Links!=links || (links!=1 && links!=2) || (info.Attr & (0x400u|0x10u))!=0) return false;
   using(var stream=new FileStream(handle,FileAccess.Read)) {
    if(stream.Length!=expected.Length || stream.Length>8192) return false;
    for(int n=0;n<expected.Length;n++) if(stream.ReadByte()!=expected[n]) return false;
    var disposition=new Disposition { DeleteFile=true };
    return SetFileInformationByHandle(handle,4,ref disposition,(uint)Marshal.SizeOf(typeof(Disposition)));
   }
  }
 }

 // Exit 2 means the file could not safely be claimed. Other failures are
 // reported separately from a live owner. No path-only deletion fallback.
 static string Input(string key) { return Environment.GetEnvironmentVariable("FRAMILO_LEASE_" + key); }
 static bool StageName(string path, string stem) {
  string prefix = stem + "-lock-";
  Guid token;
  return path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) &&
    path.EndsWith(".next", StringComparison.Ordinal) && path.Length == prefix.Length + 41 &&
    Guid.TryParseExact(path.Substring(prefix.Length, 36), "D", out token);
 }
 static int Main(string[] args) {
  try {
   string file = Input("PATH");
   if (args.Length != 1 || String.IsNullOrEmpty(file) || Path.GetFullPath(file) != file) return 1;
   string name = Path.GetFileName(file);
   string kind = name.StartsWith("session", StringComparison.Ordinal) ? "session" : "library";
   string stem = Path.Combine(Path.GetDirectoryName(file),kind);
   bool primary = file == stem + ".lock";
   if (args[0] == "publish") {
    string stage = Input("STAGE");
    if (!primary || String.IsNullOrEmpty(stage) || !StageName(stage,stem)) return 1;
    return Publish(file,stage) ? 0 : 2;
   }
   if (args[0] != "retire" || (!primary && !StageName(file,stem))) return 1;
   byte[] expected = Convert.FromBase64String(Input("BYTES"));
   if (expected.Length == 0 || expected.Length > 8192) return 1;
   return Retire(file,Input("INODE"),Input("VOLUME"),UInt32.Parse(Input("LINKS")),expected) ? 0 : 2;
  } catch (Exception) { return 1; }
 }
}
