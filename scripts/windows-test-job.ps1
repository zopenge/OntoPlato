param(
    [Parameter(Mandatory = $true)][string]$Node,
    [Parameter(Mandatory = $true)][string]$Runner
)

$ErrorActionPreference = 'Stop'
try {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

public static class WindowsTestJob {
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits {
        public BasicLimits BasicLimitInformation;
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting {
        public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref ExtendedLimits limits, int length);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(SafeFileHandle job, int type, out Accounting accounting, int length, IntPtr returnLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(SafeFileHandle job, uint exitCode);

    private static void Check(bool success, string action) {
        if (!success) throw new Win32Exception(Marshal.GetLastWin32Error(), action);
    }

    private static uint ActiveProcesses(SafeFileHandle job) {
        Accounting counts;
        // JobObjectBasicAccountingInformation (1)
        Check(QueryInformationJobObject(job, 1, out counts, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero), "Cannot query the Windows test job");
        return counts.ActiveProcesses;
    }

    private static void Drain(SafeFileHandle job) {
        if (ActiveProcesses(job) == 0) return;
        Check(TerminateJobObject(job, 130), "Cannot terminate the Windows test job");
        var elapsed = Stopwatch.StartNew();
        while (ActiveProcesses(job) != 0) {
            if (elapsed.ElapsedMilliseconds >= 5000) throw new TimeoutException("Processes did not exit from the Windows test job");
            Thread.Sleep(20);
        }
    }

    public static int Run(string node, string runner) {
        using (var job = CreateJobObject(IntPtr.Zero, null)) {
            Check(!job.IsInvalid, "Cannot create the Windows test job");
            var limits = new ExtendedLimits();
            limits.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            // JobObjectExtendedLimitInformation (9)
            Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))), "Cannot configure the Windows test job");
            // The CLI closes this pipe on interruption; Windows closes it if the CLI dies.
            var disconnect = Task.Factory.StartNew(() => Console.OpenStandardInput().ReadByte(), TaskCreationOptions.LongRunning);
            if (disconnect.IsCompleted) return 130;

            // Keep the inherited console so interactive runs can display the scheduler's output.
            var start = new ProcessStartInfo(node, "\"" + runner + "\"") {
                UseShellExecute = false, RedirectStandardInput = true,
            };
            using (var worker = Process.Start(start)) {
                bool assigned = false;
                try {
                    Check(AssignProcessToJobObject(job, worker.SafeHandle), "Cannot assign the Windows test runner to its job");
                    assigned = true;
                    if (disconnect.IsCompleted) return 130;
                    // The runner cannot spawn children before it receives this handshake.
                    worker.StandardInput.Write("start");
                    worker.StandardInput.Close();
                    while (!disconnect.IsCompleted && !worker.WaitForExit(50)) { }
                    return disconnect.IsCompleted ? 130 : worker.ExitCode;
                } finally {
                    if (assigned) Drain(job);
                    else if (!worker.HasExited) worker.Kill();
                }
            }
        }
    }
}
'@
    exit [WindowsTestJob]::Run($Node, $Runner)
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
