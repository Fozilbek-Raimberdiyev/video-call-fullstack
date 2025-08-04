const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

// Store active rooms and users
const rooms = new Map();
const users = new Map();

// Helper function to find socket by userId
function findSocketByUserId(userId) {
  for (const [socketId, userData] of users.entries()) {
    if (userData.userId === userId) {
      return socketId;
    }
  }
  return null;
}

// Helper function to get room users
function getRoomUsers(roomId) {
  const room = rooms.get(roomId);
  if (!room) return [];
  
  return Array.from(room).map(socketId => {
    const userData = users.get(socketId);
    return userData ? userData.userId : null;
  }).filter(Boolean);
}

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  // Join room
  socket.on('join-room', (roomId, userId) => {
    console.log(`User ${userId} joining room ${roomId}`);
    
    socket.join(roomId);
    users.set(socket.id, { userId, roomId });

    if (!rooms.has(roomId)) {
      rooms.set(roomId, new Set());
    }
    
    const room = rooms.get(roomId);
    
    // Get existing users before adding the new one
    const existingUsers = getRoomUsers(roomId);
    console.log('Existing users in room:', existingUsers);
    
    // Add new user to room
    room.add(socket.id);

    // Send list of existing users to the new user (excluding themselves)
    const filteredExistingUsers = existingUsers.filter(id => id !== userId);
    if (filteredExistingUsers.length > 0) {
      socket.emit('existing-users', filteredExistingUsers);
    }

    // Notify others in the room about new user
    socket.to(roomId).emit('user-joined', {
      userId: userId,
      username: userId
    });

    // Send room info to the new user
    socket.emit('room-joined', {
      roomId,
      userCount: room.size
    });

    console.log(`Room ${roomId} now has ${room.size} users:`, getRoomUsers(roomId));
  });

  // Handle WebRTC signaling
  socket.on('offer', (data) => {
    console.log(`📞 Offer from ${data.caller} to ${data.target}`);
    const targetSocketId = findSocketByUserId(data.target);
    if (targetSocketId) {
      console.log(`✅ Forwarding offer to socket: ${targetSocketId}`);
      io.to(targetSocketId).emit('offer', {
        signal: data.signal,
        caller: data.caller
      });
    } else {
      console.log(`❌ Target user ${data.target} not found`);
    }
  });

  socket.on('answer', (data) => {
    console.log(`📞 Answer from ${data.caller} to ${data.target}`);
    const targetSocketId = findSocketByUserId(data.target);
    if (targetSocketId) {
      console.log(`✅ Forwarding answer to socket: ${targetSocketId}`);
      io.to(targetSocketId).emit('answer', {
        signal: data.signal,
        caller: data.caller
      });
    } else {
      console.log(`❌ Target user ${data.target} not found`);
    }
  });

  socket.on('ice-candidate', (data) => {
    console.log(`🧊 ICE candidate from ${data.caller} to ${data.target}`);
    const targetSocketId = findSocketByUserId(data.target);
    if (targetSocketId) {
      console.log(`✅ Forwarding ICE candidate to socket: ${targetSocketId}`);
      io.to(targetSocketId).emit('ice-candidate', {
        candidate: data.candidate,
        caller: data.caller
      });
    } else {
      console.log(`❌ Target user ${data.target} not found`);
    }
  });

  // Chat messages
  socket.on('chat-message', (data) => {
    const user = users.get(socket.id);
    if (user) {
      console.log(`Chat message from ${user.userId} in room ${user.roomId}: ${data.message}`);
      // Broadcast message to the room including sender
      io.to(user.roomId).emit('chat-message', {
        userId: user.userId,
        message: data.message,
        timestamp: new Date().toISOString()
      });
    }
  });

  // Media state changes
  socket.on('toggle-video', (isEnabled) => {
    const user = users.get(socket.id);
    if (user) {
      console.log(`${user.userId} toggled video: ${isEnabled}`);
      socket.to(user.roomId).emit('user-toggle-video', {
        userId: user.userId,
        isEnabled
      });
    }
  });

  socket.on('toggle-audio', (isEnabled) => {
    const user = users.get(socket.id);
    if (user) {
      console.log(`${user.userId} toggled audio: ${isEnabled}`);
      socket.to(user.roomId).emit('user-toggle-audio', {
        userId: user.userId,
        isEnabled
      });
    }
  });

  // Screen sharing
  socket.on('start-screen-share', () => {
    const user = users.get(socket.id);
    if (user) {
      console.log(`${user.userId} started screen sharing`);
      socket.to(user.roomId).emit('user-screen-share', {
        userId: user.userId,
        isSharing: true
      });
    }
  });

  socket.on('stop-screen-share', () => {
    const user = users.get(socket.id);
    if (user) {
      console.log(`${user.userId} stopped screen sharing`);
      socket.to(user.roomId).emit('user-screen-share', {
        userId: user.userId,
        isSharing: false
      });
    }
  });

  // Handle disconnect
  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    handleUserLeave(socket);
  });

  // Leave room manually
  socket.on('leave-room', () => {
    console.log('User manually left room:', socket.id);
    handleUserLeave(socket);
  });

  // Helper function to handle user leaving
  function handleUserLeave(socket) {
    const user = users.get(socket.id);
    if (user) {
      const room = rooms.get(user.roomId);
      if (room) {
        room.delete(socket.id);
        
        // Notify others in the room
        socket.to(user.roomId).emit('user-left', user.userId);
        
        console.log(`User ${user.userId} left room ${user.roomId}`);
        console.log(`Room ${user.roomId} now has ${room.size} users:`, getRoomUsers(user.roomId));
        
        // Clean up empty rooms
        if (room.size === 0) {
          rooms.delete(user.roomId);
          console.log(`Room ${user.roomId} deleted (empty)`);
        }
      }
      
      socket.leave(user.roomId);
    }
    
    users.delete(socket.id);
  }
});

const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

server.listen(PORT, () => {
  console.log(`Video call server running on port ${PORT}`);
  console.log(`Open http://localhost:${PORT} to access the app`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down gracefully');
  server.close(() => {
    console.log('Process terminated');
  });
});

process.on('SIGINT', () => {
  console.log('SIGINT received, shutting down gracefully');
  server.close(() => {
    console.log('Process terminated');
  });
});
