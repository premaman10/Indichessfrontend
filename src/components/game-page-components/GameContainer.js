import React, { useState, useEffect, useRef } from "react";
import BoardLayout from "./BoardLayout";
import GamePlayControlContainer from "./GamePlayControlContainer";

const GameContainer = ({ matchId, stompClient, isConnected, playerColor, initialGameData, gameType = 'standard' }) => {
  const [moves, setMoves] = useState([]);

  // Local state for the CURRENT board FEN to track turns instantly
  // Use initial FEN from server, or standard starting position if not provided
  const [currentFen, setCurrentFen] = useState(
    initialGameData?.fen || initialGameData?.fenCurrent || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
  );

  // Sync local FEN with server data when it changes
  useEffect(() => {
    if (initialGameData?.fen || initialGameData?.fenCurrent) {
      setCurrentFen(initialGameData.fen || initialGameData.fenCurrent);
    }
  }, [initialGameData?.fen, initialGameData?.fenCurrent]);

  // Robust turn initialization from FEN
  const getTurnFromFen = (fen) => {
    if (!fen) return null;
    const parts = fen.split(' ');
    // Standard FEN: rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1
    // Active color is the 2nd part: 'w' or 'b'
    return parts[1];
  };

  const currentFenTurn = getTurnFromFen(currentFen);

  // STATELESS calculation of isMyTurn
  // This re-runs every render, so it's never stale
  const calculateIsMyTurn = (fenTurn, gameData, color) => {
    if (fenTurn) {
      return (color === 'white' && fenTurn === 'w') || (color === 'black' && fenTurn === 'b');
    }
    // Fallback only if FEN is missing
    return gameData?.isMyTurn ?? gameData?.myTurn ?? (color === 'white');
  };

  const isMyTurn = calculateIsMyTurn(currentFenTurn, initialGameData, playerColor);

  // Debugging logs
  useEffect(() => {
    console.log("DEBUGGER: Render State", {
      playerColor,
      currentFen,
      currentFenTurn,
      isMyTurn,
      gameType
    });
  }, [playerColor, currentFen, currentFenTurn, isMyTurn, gameType]);
  const [gameStatus, setGameStatus] = useState(initialGameData?.status || "Game started");
  const [opponentMove, setOpponentMove] = useState(null); // To trigger board updates
  const [gameResult, setGameResult] = useState(null); // { winner: 'white'|'black'|'draw', reason: 'checkmate'|'resignation'|'draw offer' }
  const [drawOffer, setDrawOffer] = useState(null); // { from: username }

  // BLITZ TIMER: 10 minutes = 600 seconds PER PLAYER (chess clock style)
  const BLITZ_TIME_PER_PLAYER = 600; // 10 minutes in seconds
  const [myBlitzTime, setMyBlitzTime] = useState(BLITZ_TIME_PER_PLAYER);
  const [opponentBlitzTime, setOpponentBlitzTime] = useState(BLITZ_TIME_PER_PLAYER);
  const blitzTimerRef = useRef(null);
  const opponentTimerRef = useRef(null); // For simulating opponent timer countdown

  // RAPID TIMER: 3 minutes per move (resets after each move)
  const RAPID_TIME_PER_MOVE = 180; // 3 minutes in seconds
  const [rapidTimeRemaining, setRapidTimeRemaining] = useState(RAPID_TIME_PER_MOVE);
  const rapidTimerRef = useRef(null);

  const moveSubscriptionRef = useRef(null);

  // Listen for WebSocket messages
  useEffect(() => {
    if (!stompClient || !isConnected) return;

    // Subscribe to move updates
    moveSubscriptionRef.current = stompClient.subscribe(`/topic/moves/${matchId}`, (message) => {
      try {
        const moveData = JSON.parse(message.body);
        console.log("Received opponent move:", moveData);

        // Check for error header or content
        if (moveData.moveNotation && moveData.moveNotation.startsWith("ERROR:")) {
          console.error("Move error:", moveData.moveNotation);
          alert(moveData.moveNotation); // Notify user of the error
          return;
        }

        // Set opponent move to trigger board update
        setOpponentMove(moveData);

        // UPDATE LOCAL FEN to switch turns immediately
        // Prioritize 'fen' from move object, or 'fenAfter' if available
        const nextFen = moveData.fen || moveData.fenAfter || moveData.move?.fen;
        if (nextFen) {
          console.log("DEBUG: Updating FEN from move:", nextFen);
          setCurrentFen(nextFen);
        } else {
          console.warn("DEBUG: No FEN in move data, turn might not update!", moveData);
        }

        // BLITZ MODE: Update opponent's timer from move data (frozen time)
        if (gameType === 'blitz' && moveData.playerColor !== playerColor && moveData.timeRemaining !== undefined) {
          setOpponentBlitzTime(moveData.timeRemaining);
        }

        // RAPID MODE: Reset the timer when any move is received
        if (gameType === 'rapid') {
          setRapidTimeRemaining(RAPID_TIME_PER_MOVE);
        }

        // Update status only
        if (moveData.playerColor === playerColor) {
          setGameStatus("Waiting for opponent...");
        } else {
          setGameStatus("Your turn!");
        }

        // Add move to history if provided
        if (moveData.move) {
          addMove(moveData.move);
        }
      } catch (error) {
        console.error("Error parsing move data:", error);
      }
    });

    // Subscribe to resignation events
    stompClient.subscribe(`/topic/game-state/${matchId}/resignation`, (message) => {
      try {
        const data = JSON.parse(message.body);
        console.log("Resignation event:", data);
        const winner = data.winner || (data.playerColor === 'white' ? 'black' : 'white');
        setGameResult({ winner, reason: 'resignation', resignedPlayer: data.playerColor });
        setGameStatus(`Game Over - ${winner.toUpperCase()} wins by resignation`);
        alert(`${winner.toUpperCase()} wins! Opponent resigned.`);
      } catch (error) {
        console.error("Error parsing resignation data:", error);
      }
    });

    // Subscribe to draw offers
    stompClient.subscribe(`/topic/game-state/${matchId}/draw-offer`, (message) => {
      try {
        const data = JSON.parse(message.body);
        console.log("Draw offer received:", data);
        // Only show to opponent
        if (data.fromColor !== playerColor) {
          setDrawOffer({ from: data.fromColor });
        }
      } catch (error) {
        console.error("Error parsing draw offer:", error);
      }
    });

    // Subscribe to draw responses  
    stompClient.subscribe(`/topic/game-state/${matchId}/draw-response`, (message) => {
      try {
        const data = JSON.parse(message.body);
        console.log("Draw response:", data);
        if (data.accepted) {
          setGameResult({ winner: 'draw', reason: 'agreement' });
          setGameStatus("Game Over - Draw by agreement");
          alert("Game ended in a draw by mutual agreement!");
        } else {
          alert("Draw offer declined.");
        }
        setDrawOffer(null);
      } catch (error) {
        console.error("Error parsing draw response:", error);
      }
    });

    // Subscribe to checkmate events
    stompClient.subscribe(`/topic/game-state/${matchId}/checkmate`, (message) => {
      try {
        const data = JSON.parse(message.body);
        console.log("Checkmate event:", data);
        setGameResult({ winner: data.winner, reason: 'checkmate' });
        setGameStatus(`Game Over - ${data.winner.toUpperCase()} wins by checkmate!`);
        alert(`${data.winner.toUpperCase()} wins by checkmate!`);
      } catch (error) {
        console.error("Error parsing checkmate data:", error);
      }
    });

    // Subscribe to timeout events (when a player runs out of time)
    stompClient.subscribe(`/topic/game-state/${matchId}/timeout`, (message) => {
      try {
        const data = JSON.parse(message.body);
        console.log("Timeout event:", data);
        const loser = data.loser;
        const winner = loser === 'white' ? 'black' : 'white';

        // Clear all timers
        if (blitzTimerRef.current) clearInterval(blitzTimerRef.current);
        if (opponentTimerRef.current) clearInterval(opponentTimerRef.current);

        setGameResult({ winner: winner, reason: 'timeout' });
        setGameStatus(`Game Over - ${winner.toUpperCase()} wins on time!`);

        if (loser === playerColor) {
          alert(`Time's up! You lost on time. ${winner.toUpperCase()} wins!`);
        } else {
          alert(`Opponent ran out of time! You win!`);
        }
      } catch (error) {
        console.error("Error parsing timeout data:", error);
      }
    });

    // Subscribe to game state updates
    stompClient.subscribe(`/topic/game-state/${matchId}`, (message) => {
      try {
        const state = JSON.parse(message.body);
        console.log("Game state update:", state);

        if (state.fen) {
          setCurrentFen(state.fen);
        }

        if (state.status) {
          setGameStatus(state.status);
        }

        // REMOVED: setIsMyTurn manual update

        if (state.result) {
          // Game ended
          setGameStatus(`Game Over: ${state.result}`);
          alert(`Game Over: ${state.result}`);
        }
      } catch (error) {
        console.error("Error parsing game state:", error);
      }
    });

    return () => {
      if (moveSubscriptionRef.current) {
        moveSubscriptionRef.current.unsubscribe();
      }
    };
  }, [stompClient, isConnected, matchId]);

  // Subscribe to timer updates from opponent (for blitz mode)
  useEffect(() => {
    if (!stompClient || !isConnected || gameType !== 'blitz') return;

    const timerSubscription = stompClient.subscribe(`/topic/timer/${matchId}`, (message) => {
      try {
        const timerData = JSON.parse(message.body);
        // Only update if it's opponent's timer
        if (timerData.playerColor !== playerColor) {
          setOpponentBlitzTime(timerData.timeRemaining);
        }
      } catch (error) {
        console.error("Error parsing timer data:", error);
      }
    });

    return () => {
      timerSubscription.unsubscribe();
    };
  }, [stompClient, isConnected, matchId, playerColor, gameType]);

  // BLITZ TIMER COUNTDOWN (chess clock style - only runs on YOUR turn)
  useEffect(() => {
    if (!isConnected || gameResult || gameType !== 'blitz') return;

    // Only run timer when it's my turn
    if (!isMyTurn) {
      // Clear timer when it's not my turn (pause)
      if (blitzTimerRef.current) {
        clearInterval(blitzTimerRef.current);
        blitzTimerRef.current = null;
      }
      return;
    }

    // Clear any existing timer before starting new one
    if (blitzTimerRef.current) {
      clearInterval(blitzTimerRef.current);
    }

    blitzTimerRef.current = setInterval(() => {
      setMyBlitzTime((prev) => {
        const newTime = prev - 1;

        // Broadcast timer update to opponent
        if (stompClient && newTime >= 0) {
          stompClient.publish({
            destination: `/app/game/${matchId}/timer-update`,
            body: JSON.stringify({
              matchId,
              playerColor,
              timeRemaining: newTime
            })
          });
        }

        if (newTime <= 0) {
          // Time's up! Player loses
          clearInterval(blitzTimerRef.current);
          if (stompClient) {
            stompClient.publish({
              destination: `/app/game/${matchId}/timeout`,
              body: JSON.stringify({ matchId, loser: playerColor })
            });
          }
          const winner = playerColor === 'white' ? 'black' : 'white';
          setGameStatus(`Time's up - ${winner} wins!`);
          setGameResult({ winner: winner, reason: 'timeout' });
          alert(`Time's up! You lost on time.`);
          return 0;
        }
        return newTime;
      });
    }, 1000);

    return () => {
      if (blitzTimerRef.current) {
        clearInterval(blitzTimerRef.current);
      }
    };
  }, [isConnected, matchId, stompClient, gameResult, gameType, isMyTurn, playerColor]);

  // OPPONENT TIMER SIMULATION (estimate opponent's time counting down when it's their turn)
  useEffect(() => {
    if (!isConnected || gameResult || gameType !== 'blitz') return;

    // Only simulate when it's opponent's turn (not my turn)
    if (isMyTurn) {
      // Stop opponent timer simulation when it becomes my turn
      if (opponentTimerRef.current) {
        clearInterval(opponentTimerRef.current);
        opponentTimerRef.current = null;
      }
      return;
    }

    // Clear any existing simulation
    if (opponentTimerRef.current) {
      clearInterval(opponentTimerRef.current);
    }

    // Simulate opponent timer counting down
    opponentTimerRef.current = setInterval(() => {
      setOpponentBlitzTime((prev) => {
        if (prev <= 0) {
          clearInterval(opponentTimerRef.current);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (opponentTimerRef.current) {
        clearInterval(opponentTimerRef.current);
      }
    };
  }, [isConnected, gameResult, gameType, isMyTurn]);

  // RAPID TIMER COUNTDOWN (only for rapid games - per-move timer)
  // Timer only runs when it's YOUR turn
  // When time runs out, turn passes to opponent automatically
  useEffect(() => {
    if (!isConnected || gameResult || gameType !== 'rapid') return;

    // Only run timer when it's my turn
    if (!isMyTurn) {
      // Clear timer when it's not my turn
      if (rapidTimerRef.current) {
        clearInterval(rapidTimerRef.current);
        rapidTimerRef.current = null;
      }
      return;
    }

    // Clear any existing rapid timer
    if (rapidTimerRef.current) {
      clearInterval(rapidTimerRef.current);
    }

    rapidTimerRef.current = setInterval(() => {
      setRapidTimeRemaining((prev) => {
        if (prev <= 1) {
          clearInterval(rapidTimerRef.current);

          // Instead of ending game, skip turn to opponent
          if (stompClient) {
            stompClient.publish({
              destination: `/app/game/${matchId}/skip-turn`,
              body: JSON.stringify({
                matchId,
                playerColor: playerColor,
                reason: 'timeout'
              })
            });
          }

          // Reset timer for next turn
          setGameStatus(`Time's up! Turn passed to opponent.`);
          alert(`Time's up! Your turn was skipped.`);

          // Reset timer to 3 min for next turn
          return RAPID_TIME_PER_MOVE;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (rapidTimerRef.current) {
        clearInterval(rapidTimerRef.current);
      }
    };
  }, [isConnected, matchId, stompClient, gameResult, gameType, isMyTurn, playerColor]);

  const addMove = (move) => {
    // Your existing move adding logic
    if (move.piece !== move.piece.toLowerCase()) {
      // White's move
      const newMove = {
        move: move,
        moveToWhite: move.moveTo,
        fen: move.fen,
        tc: `White's Turn: ${move.tc || ''}`,
        tr: move.tr || ''
      };
      setMoves((moves) => [...moves, newMove]);
    } else {
      // Black's move - update last move
      setMoves((prevMoves) => {
        if (prevMoves.length === 0) return prevMoves;

        const newMoves = [...prevMoves];
        const lastMove = {
          ...newMoves[newMoves.length - 1],
          moveToBlack: move.moveTo,
          tc: `Black's Turn: ${move.tc || ''}`,
          tr: move.tr || '',
          fen: move.fen
        };
        newMoves[newMoves.length - 1] = lastMove;
        return newMoves;
      });
    }
  };

  // Function to send move to server
  const sendMove = (moveData) => {
    if (!stompClient || !isConnected) {
      alert("Not connected to server!");
      return false;
    }

    if (!isMyTurn) {
      alert("It's not your turn!");
      return false;
    }

    console.log("Sending move to server:", moveData);

    // Send move via WebSocket - include timer for opponent sync
    stompClient.publish({
      destination: `/app/game/${matchId}/move`,
      body: JSON.stringify({
        ...moveData,
        playerColor: playerColor,
        timestamp: new Date().toISOString(),
        matchId: matchId,
        timeRemaining: gameType === 'blitz' ? myBlitzTime : undefined // Include frozen time for blitz
      })
    });

    // setIsMyTurn(false); // REMOVED: Derived from state
    setGameStatus("Waiting for opponent...");
    return true;
  };

  // Function to handle game actions
  const handleGameAction = (action, data = {}) => {
    if (!stompClient || !isConnected) {
      alert("Not connected to server!");
      return;
    }

    console.log(`Sending ${action} action:`, data);

    stompClient.publish({
      destination: `/app/game/${matchId}/${action}`,
      body: JSON.stringify({
        ...data,
        playerColor: playerColor,
        timestamp: new Date().toISOString(),
        matchId: matchId
      })
    });
  };

  return (
    <div className="game-container">
      {/* Game status bar */}
      <div className="game-status-bar">
        {/* DEBUG BANNER */}
        <div style={{ backgroundColor: '#333', color: '#fff', padding: '5px', fontSize: '10px', textAlign: 'center', lineHeight: '1.2' }}>
          DEBUG: You are <strong>{playerColor}</strong> |
          FEN Turn: <strong>{currentFenTurn}</strong> |
          Can Move: <strong>{isMyTurn ? 'YES' : 'NO'}</strong> |
          Synced: {isConnected ? 'YES' : 'NO'} <br />
          Current FEN: {currentFen ? currentFen.substring(0, 30) + "..." : "NULL"}
        </div>

        <div className="status-info">
          <span className={`connection-status ${isConnected ? 'connected' : 'disconnected'}`}>
            {isConnected ? '🟢 Connected' : '🔴 Disconnected'}
          </span>
          <span className="player-info">Playing as: <strong>{playerColor}</strong></span>
          <span className="turn-info">{gameStatus}</span>
          <span className="turn-indicator">{isMyTurn ? '✓ Your turn' : '⏳ Opponent\'s turn'}</span>
        </div>

        {/* BLITZ TIMER DISPLAY - Chess clock style, shows BOTH players' timers */}
        {gameType === 'blitz' && (
          <div style={{ display: 'flex', gap: '15px', alignItems: 'center' }}>
            {/* Your Timer */}
            <div style={{
              backgroundColor: myBlitzTime <= 60 ? '#ff4444' : (isMyTurn ? '#4CAF50' : '#666'),
              color: '#fff',
              padding: '10px 15px',
              borderRadius: '8px',
              fontSize: '18px',
              fontWeight: 'bold',
              textAlign: 'center',
              minWidth: '100px',
              boxShadow: isMyTurn ? '0 0 10px rgba(76, 175, 80, 0.5)' : '0 2px 8px rgba(0,0,0,0.2)',
              border: isMyTurn ? '2px solid #fff' : '2px solid transparent',
              animation: myBlitzTime <= 10 && isMyTurn ? 'pulse 1s infinite' : 'none'
            }}>
              👤 You ({playerColor})<br />
              {Math.floor(myBlitzTime / 60)}:{(myBlitzTime % 60).toString().padStart(2, '0')}
              <div style={{ fontSize: '10px', marginTop: '2px' }}>
                {isMyTurn ? '⏳ Running' : '⏸️ Paused'}
              </div>
            </div>

            <span style={{ color: '#fff', fontSize: '20px', fontWeight: 'bold' }}>vs</span>

            {/* Opponent Timer */}
            <div style={{
              backgroundColor: opponentBlitzTime <= 60 ? '#ff4444' : (!isMyTurn ? '#4CAF50' : '#666'),
              color: '#fff',
              padding: '10px 15px',
              borderRadius: '8px',
              fontSize: '18px',
              fontWeight: 'bold',
              textAlign: 'center',
              minWidth: '100px',
              boxShadow: !isMyTurn ? '0 0 10px rgba(76, 175, 80, 0.5)' : '0 2px 8px rgba(0,0,0,0.2)',
              border: !isMyTurn ? '2px solid #fff' : '2px solid transparent',
              animation: opponentBlitzTime <= 10 && !isMyTurn ? 'pulse 1s infinite' : 'none'
            }}>
              👤 Opponent<br />
              {Math.floor(opponentBlitzTime / 60)}:{(opponentBlitzTime % 60).toString().padStart(2, '0')}
              <div style={{ fontSize: '10px', marginTop: '2px' }}>
                {!isMyTurn ? '⏳ Running' : '⏸️ Paused'}
              </div>
            </div>
          </div>
        )}

        {/* RAPID TIMER DISPLAY - Show single timer like blitz, resets per move */}
        {gameType === 'rapid' && (
          <div style={{
            backgroundColor: rapidTimeRemaining <= 30 ? '#ff4444' : (isMyTurn ? '#4CAF50' : '#666'),
            color: '#fff',
            padding: '10px 20px',
            borderRadius: '8px',
            fontSize: '24px',
            fontWeight: 'bold',
            textAlign: 'center',
            minWidth: '140px',
            boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
            animation: rapidTimeRemaining <= 10 && isMyTurn ? 'pulse 1s infinite' : 'none'
          }}>
            ⏱️ Your Time<br />
            {Math.floor(rapidTimeRemaining / 60)}:{(rapidTimeRemaining % 60).toString().padStart(2, '0')}
            <div style={{ fontSize: '12px', marginTop: '4px' }}>
              {isMyTurn ? '⏳ Running...' : '⏸️ Paused'}
            </div>
          </div>
        )}

        <div className="game-actions">
          <button
            className="btn-action btn-resign"
            onClick={() => {
              if (window.confirm("Are you sure you want to resign?")) {
                handleGameAction('resign');
              }
            }}
          >
            Resign
          </button>
          <button
            className="btn-action btn-draw"
            onClick={() => handleGameAction('draw')}
          >
            Offer Draw
          </button>
        </div>
      </div>

      <BoardLayout
        addMove={addMove}
        sendMove={sendMove}
        opponentMove={opponentMove} // Pass opponent's move down
        playerColor={playerColor}
        isMyTurn={isMyTurn}
        matchId={matchId}
        isConnected={isConnected}
        initialBoard={initialGameData?.board}
      />
      <GamePlayControlContainer
        moves={moves}
        matchId={matchId}
        stompClient={stompClient}
        isConnected={isConnected}
        playerColor={playerColor}
      />
    </div>
  );
};

export default GameContainer;