//! What a terminal of the window shows: a tmux client attached to a session or to a command line, running in a
//! pseudo-terminal.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{Child, MasterPty, PtySize, native_pty_system};

use crate::tmux::Tmux;

pub struct Terminal {
    tmux: Tmux,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    client: Box<dyn Child + Send + Sync>,
    client_tty: PathBuf,
}

impl Terminal {
    /// Attaches a client to `session` and passes everything it shows to `on_output`, from another thread, which calls
    /// `on_end` once the client has ended: with its session, or because it was ended.
    pub fn attach(
        tmux: &Tmux,
        session: &str,
        cols: u16,
        rows: u16,
        mut on_output: impl FnMut(&[u8]) + Send + 'static,
        on_end: impl FnOnce() + Send + 'static,
    ) -> Result<Terminal, String> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| format!("no terminal could be opened: {error}"))?;
        let client_tty = pair.master.tty_name().ok_or("the terminal has no name")?;
        let client = pair
            .slave
            .spawn_command(tmux.attach_command(session))
            .map_err(|error| format!("tmux could not attach: {error}"))?;
        drop(pair.slave);
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|error| error.to_string())?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|error| error.to_string())?;
        thread::spawn(move || {
            let mut buffer = [0u8; 16 * 1024];
            while let Ok(count) = reader.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                on_output(&buffer[..count]);
            }
            on_end();
        });
        let mut terminal = Terminal {
            tmux: tmux.clone(),
            master: pair.master,
            writer,
            client,
            client_tty,
        };
        terminal.wait_until_attached()?;
        Ok(terminal)
    }

    /// Sends typed bytes to the session shown.
    pub fn input(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.writer
            .write_all(bytes)
            .and_then(|()| self.writer.flush())
            .map_err(|error| error.to_string())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| error.to_string())
    }

    /// Shows `session` instead; typing then goes to it.
    pub fn select(&self, session: &str) -> Result<(), String> {
        self.tmux.switch_client(&self.client_tty, session)
    }

    /// Ends the client in the background: it is given a moment to end on its own, which nothing has to wait for.
    pub fn retire(self) {
        thread::spawn(move || drop(self));
    }

    /// A session can be switched to only once the server knows the client. One that has ended, as its session has, is not
    /// waited for.
    fn wait_until_attached(&mut self) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !self.tmux.client_ttys()?.contains(&self.client_tty) {
            if matches!(self.client.try_wait(), Ok(Some(_))) || Instant::now() > deadline {
                return Err("tmux did not attach".to_string());
            }
            thread::sleep(Duration::from_millis(20));
        }
        Ok(())
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = self.client.kill();
    }
}
